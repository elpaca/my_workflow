/**
 * wbi.ts - WBI 签名（bilibili 反爬参数 w_rid / wts）。
 *
 * 仿 Python bilibili-api utils/network.py 的 _get_mixin_key / _enc_wbi。
 *
 * 流程：
 *   1. 从 /x/web-interface/nav 获取 wbi_img.img_url / sub_url
 *   2. 取文件名（去扩展名）拼接 -> img_key + sub_key
 *   3. 用 OE 置换表重排，取前 32 字符 -> mixin_key
 *   4. 签名：params 加 wts=当前秒；按 key 排序；urlencode；拼接 mixin_key；md5 -> w_rid
 *
 * 参考 bilibili-API-collect 的 JS 参考实现（encodeURIComponent，过滤 !'()*）。
 */

import { createHash } from "node:crypto";

/** OE 置换表（64 项），由 Python 源码 base64 串解码而得。 */
const OE = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49,
  33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55, 40,
  61, 26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11,
  36, 20, 34, 44, 52,
];

/** 从 img_key + sub_key 派生 mixin_key（前 32 字符）。 */
export function getMixinKey(imgKey: string, subKey: string): string {
  const orig = imgKey + subKey;
  let temp = "";
  for (const idx of OE) {
    if (idx < orig.length) temp += orig[idx];
  }
  return temp.slice(0, 32);
}

/** 从 nav 返回的 wbi_img 提取 img_key / sub_key（取 URL 最后路径段去扩展名）。 */
export function extractKeys(wbiImg: {
  img_url?: string;
  sub_url?: string;
}): { imgKey: string; subKey: string } {
  const split = (url?: string): string => {
    if (!url) return "";
    const seg = url.split("/").pop() ?? "";
    return seg.split(".")[0] ?? "";
  };
  return { imgKey: split(wbiImg.img_url), subKey: split(wbiImg.sub_url) };
}

/** 计算 md5 hex。 */
function md5(s: string): string {
  return createHash("md5").update(s, "utf8").digest("hex");
}

/**
 * 对 params 做 WBI 签名，返回带 wts / w_rid 的新对象。
 * 不会修改原对象。布尔值转 0/1，undefined/null 字段跳过。
 */
export function encWbi(
  params: Record<string, unknown>,
  mixinKey: string,
): Record<string, string> {
  // 规范化：转字符串、过滤 !'()*、布尔转 0/1
  const normalized: Record<string, string> = {};
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue;
    const sv = typeof v === "boolean" ? (v ? "1" : "0") : String(v);
    normalized[k] = sv;
  }
  normalized.wts = String(Math.floor(Date.now() / 1000));

  // 按 key 排序，urlencode，过滤 !'()*
  const chrFilter = /[!'()*]/g;
  const query = Object.keys(normalized)
    .sort()
    .map((k) => {
      const value = (normalized[k] ?? "").replace(chrFilter, "");
      return `${encodeURIComponent(k)}=${encodeURIComponent(value)}`;
    })
    .join("&");

  const wRid = md5(query + mixinKey);
  return { ...normalized, w_rid: wRid };
}

/**
 * 构建带 WBI 签名的查询字符串（用于拼接到 URL）。
 * 返回的值与 encWbi 一致，再 urlencode 拼成 query string。
 */
export function buildWbiQuery(
  params: Record<string, unknown>,
  mixinKey: string,
): string {
  const signed = encWbi(params, mixinKey);
  return Object.keys(signed)
    .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(signed[k]!)}`)
    .join("&");
}
