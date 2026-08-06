/**
 * http.ts - HTTP 客户端。
 *
 * 仿 Python bilibili-api utils/network.py 的 Api 请求流程：
 *   - 默认 User-Agent + Referer 头
 *   - 附加 Credential cookie
 *   - WBI 签名（可选，对 wbi 端点）
 *   - dm 指纹参数（可选，对 dm 端点）
 *   - 解析 {code, message, data} 信封，code!=0 抛 BilibiliApiError
 *   - WBI 端点 -403 时刷新 mixin_key 重试
 *
 * 使用全局 fetch（Node 18+ / Electron 主进程可用）。
 */

import { Credential } from "./credential";
import {
  BilibiliApiError,
  BilibiliNetworkError,
  type CredentialLike,
} from "./types";
import { buildWbiQuery, extractKeys, getMixinKey } from "./wbi";

/** 默认请求头（仿 bilibili-api HEADERS + 浏览器指纹）。 */
const DEFAULT_HEADERS: Record<string, string> = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  Referer: "https://www.bilibili.com/",
  Accept: "*/*",
  "Accept-Language": "zh-CN,zh;q=0.9",
};

/** 静态 dm 指纹参数（由 browser_fingerprint.json 派生，bilibili-api 对 dm 端点注入）。 */
const DM_PARAMS: Record<string, string> = {
  dm_img_list: "[]",
  // base64("WebGL 1.0 (OpenGL ES 2.0 Chromium)") 去末 2 字符
  dm_img_str: "V2ViR0wgMS4wIChPcGVuR0wgRVMgMi4wIENocm9taXVtKQ",
  // base64("ANGLE (Intel, Intel(R) Iris(R) Xe Graphics (0x00009A49) Direct3D11 vs_5_0 ps_5_0, D3D11)") 去末 2 字符
  dm_cover_img_str:
    "QU5HTEUgKEludGVsLCBJbnRlbChSKSBJcmlzKFIpIFhlIEdyYXBoaWNzICgweDAwMDA5QTQ5KSBEaXJlY3QzRDExIHZzXzVfMCBwc181XzAsIEQzRDExKQ",
  dm_img_inter: '{"ds":[],"wh":[0,0,0],"of":[0,0,0]}',
};

/** 单次请求配置。 */
export interface RequestOptions {
  method?: "GET" | "POST";
  /** 查询参数（GET 主体 / POST 也可带）。 */
  params?: Record<string, unknown>;
  /** POST 请求体（表单编码）。 */
  data?: Record<string, unknown>;
  /** 是否需要 WBI 签名。 */
  wbi?: boolean;
  /** 是否注入 dm 指纹参数。 */
  dm?: boolean;
  /** 是否需要登录（校验 sessdata）。 */
  verify?: boolean;
  /** 额外请求头。 */
  headers?: Record<string, string>;
  /** 跳过业务 code 校验，返回原始 JSON（用于字幕内容等无信封响应）。 */
  raw?: boolean;
  /** 超时毫秒，默认 15000。 */
  timeout?: number;
}

/** 请求结果：raw=false 时为 data 字段；raw=true 时为完整 JSON。 */
type RequestResult = unknown;

/**
 * HTTP 客户端。持有 Credential 与 WBI mixin_key 缓存。
 * 多个 Api 调用共享同一个 client 实例以复用 mixin_key 缓存。
 */
export class HttpClient {
  private credential: Credential;
  private mixinKey: string | null = null;
  private mixinKeyPromise: Promise<string> | null = null;

  constructor(credential: CredentialLike = {}) {
    this.credential = credential instanceof Credential
      ? credential
      : new Credential(credential);
  }

  getCredential(): Credential {
    return this.credential;
  }

  /** 更新凭据（更换账号时）。会清空 mixin_key 缓存。 */
  setCredential(cred: CredentialLike): void {
    this.credential = cred instanceof Credential ? cred : new Credential(cred);
    this.invalidateMixinKey();
  }

  /** 清空 WBI mixin_key 缓存（-403 重试时调用）。 */
  invalidateMixinKey(): void {
    this.mixinKey = null;
    this.mixinKeyPromise = null;
  }

  /**
   * 获取 WBI mixin_key（带缓存，并发去重）。
   * 从 /x/web-interface/nav 取 wbi_img 派生。
   */
  async getMixinKey(): Promise<string> {
    if (this.mixinKey) return this.mixinKey;
    if (this.mixinKeyPromise) return this.mixinKeyPromise;
    this.mixinKeyPromise = (async () => {
      const nav = (await this.request({
        url: "https://api.bilibili.com/x/web-interface/nav",
        method: "GET",
        raw: false,
      })) as { wbi_img?: { img_url?: string; sub_url?: string } };
      const { imgKey, subKey } = extractKeys(nav.wbi_img ?? {});
      if (!imgKey || !subKey) {
        throw new BilibiliApiError(
          "nav 返回缺少 wbi_img，无法派生 mixin_key",
          -1,
          nav,
        );
      }
      this.mixinKey = getMixinKey(imgKey, subKey);
      return this.mixinKey;
    })();
    try {
      return await this.mixinKeyPromise;
    } finally {
      this.mixinKeyPromise = null;
    }
  }

  /**
   * 发起请求并解析响应。
   * WBI 端点 -403 时自动刷新 mixin_key 重试（最多 3 次）。
   */
  async request(opts: RequestOptions & { url: string }): Promise<RequestResult> {
    if (opts.verify && !this.credential.hasSessdata()) {
      throw new BilibiliApiError("该接口需要登录（缺少 SESSDATA）", -101);
    }

    const maxRetry = opts.wbi ? 3 : 1;
    let lastErr: unknown;
    for (let attempt = 0; attempt < maxRetry; attempt++) {
      try {
        return await this._doRequest(opts);
      } catch (err) {
        // WBI 端点 -403：mixin_key 可能过期，刷新重试
        if (
          opts.wbi &&
          err instanceof BilibiliApiError &&
          err.code === -403 &&
          attempt < maxRetry - 1
        ) {
          this.invalidateMixinKey();
          continue;
        }
        lastErr = err;
        break;
      }
    }
    throw lastErr;
  }

  private async _doRequest(opts: RequestOptions & {
    url: string;
  }): Promise<RequestResult> {
    const method = opts.method ?? "GET";
    const headers: Record<string, string> = {
      ...DEFAULT_HEADERS,
      ...(opts.headers ?? {}),
    };
    // cookie
    const cookie = this.credential.toCookieString();
    if (cookie) headers["Cookie"] = cookie;

    // 合并 params + dm
    let params: Record<string, unknown> = { ...(opts.params ?? {}) };
    if (opts.dm) {
      params = { ...params, ...DM_PARAMS };
    }

    // WBI 签名
    let queryString = "";
    if (Object.keys(params).length > 0) {
      if (opts.wbi) {
        const mixinKey = await this.getMixinKey();
        queryString = buildWbiQuery(params, mixinKey);
      } else {
        queryString = Object.entries(params)
          .filter(([, v]) => v !== undefined && v !== null)
          .map(
            ([k, v]) =>
              `${encodeURIComponent(k)}=${encodeURIComponent(
                typeof v === "boolean" ? (v ? "1" : "0") : String(v),
              )}`,
          )
          .join("&");
      }
    }

    let url = opts.url;
    if (queryString) url += `?${queryString}`;

    let body: string | undefined;
    if (method === "POST" && opts.data) {
      body = Object.entries(opts.data)
        .filter(([, v]) => v !== undefined && v !== null)
        .map(
          ([k, v]) =>
            `${encodeURIComponent(k)}=${encodeURIComponent(
              typeof v === "boolean" ? (v ? "1" : "0") : String(v),
            )}`,
        )
        .join("&");
      headers["Content-Type"] = "application/x-www-form-urlencoded";
    }

    const controller = new AbortController();
    const timeoutMs = opts.timeout ?? 15000;
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    const fetchOpts: RequestInit = {
      method,
      headers,
      signal: controller.signal,
    };
    if (body !== undefined) {
      fetchOpts.body = body;
    }

    let resp: Response;
    try {
      resp = await fetch(url, fetchOpts);
    } catch (err) {
      clearTimeout(timer);
      throw new BilibiliNetworkError(
        `请求失败: ${String((err as Error).message ?? err)}`,
      );
    }
    clearTimeout(timer);

    if (!resp.ok) {
      const text = await resp.text().catch(() => "");
      throw new BilibiliNetworkError(
        `HTTP ${resp.status}: ${text.slice(0, 200)}`,
        resp.status,
      );
    }

    const text = await resp.text();
    // 字幕内容等无信封响应直接返回
    if (opts.raw) {
      try {
        return JSON.parse(text);
      } catch {
        return text;
      }
    }

    // 解析 {code, message, data} 信封
    let json: Record<string, unknown>;
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      throw new BilibiliNetworkError(`响应非 JSON: ${text.slice(0, 200)}`);
    }

    const code = json["code"];
    if (code === undefined) {
      // 部分接口用 OK/result 字段
      if (json["OK"] !== undefined) {
        if (json["OK"] !== 1) {
          throw new BilibiliApiError(
            (json["msg"] as string) ?? "OK 不为 1",
            -1,
            json,
          );
        }
        return json["data"] ?? json["result"] ?? json;
      }
      throw new BilibiliApiError("响应缺少 code 字段", -1, json);
    }
    if (code !== 0) {
      const msg =
        (json["message"] as string) ??
        (json["msg"] as string) ??
        "接口返回错误";
      throw new BilibiliApiError(msg, code as number, json);
    }
    return json["data"] ?? json["result"];
  }
}
