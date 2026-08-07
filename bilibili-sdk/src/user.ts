/**
 * user.ts - 用户相关接口。
 *
 * 仿 Python bilibili-api user.py + search.py：
 *   - searchUsers(keyword) -> /x/web-interface/wbi/search/type (search_type=bili_user)
 *   - getUserInfo(uid)     -> /x/space/wbi/acc/info
 *   - getUserVideos(uid)   -> /x/space/wbi/arc/search
 *
 * WBI 签名必需；acc/info 与 arc/search 还注入 dm 指纹。
 */

import { HttpClient } from "./http";
import type {
  SearchedUser,
  UserInfo,
  UserVideo,
  VideoOrder,
  UserSearchOrder,
  Following,
} from "./types";

/**
 * 规范化 bilibili 资源 URL：
 * - `//host/path`（协议相对）-> `https://host/path`
 * - `http://...` -> `https://...`（统一升 https，避免 mixed-content / CSP http 源）
 * - 其它（已带 https: 或空串）原样返回。
 *
 * bilibili 各接口对图片字段的协议返回不一致：搜索 `upic` 常为 `//i0.hdslb.com/...`，
 * `acc/info` 的 `face` 为 `http://...`，`arc/search` 的 `pic` 一般为 `http://...`。
 * 在 Electron `file://` 上下文下，`//` 开头会被解析为 `file://host`，导致图片加载失败。
 */
function normalizeBiliUrl(url: string): string {
  if (!url) return url;
  if (url.startsWith("//")) return "https:" + url;
  if (url.startsWith("http://")) return "https://" + url.slice(7);
  return url;
}

/** 用户搜索结果。 */
export interface SearchUsersResult {
  users: SearchedUser[];
  /** 当前页。 */
  page: number;
  /** 页大小。 */
  pageSize: number;
  /** 是否还有更多（bilibili search/type 不直接返回总数，用 result 长度判断）。 */
  hasMore: boolean;
}

/** 投稿视频列表结果。 */
export interface UserVideosResult {
  videos: UserVideo[];
  total: number;
  page: number;
  pageSize: number;
}

/** 关注列表结果。 */
export interface FollowingsResult {
  list: Following[];
  total: number;
  page: number;
  pageSize: number;
}

export class User {
  private client: HttpClient;
  readonly uid: number;

  constructor(client: HttpClient, uid: number) {
    this.client = client;
    this.uid = uid;
  }

  /**
   * 搜索用户（模糊）。
   * @param keyword 用户名关键词
   * @param page 页码（1-based）
   * @param order 排序：fans=按粉丝数, level=按等级
   * @param orderSort 0=降序, 1=升序
   */
  static async search(
    client: HttpClient,
    keyword: string,
    opts: {
      page?: number;
      order?: UserSearchOrder;
      orderSort?: 0 | 1;
      pageSize?: number;
    } = {},
  ): Promise<SearchUsersResult> {
    const page = opts.page ?? 1;
    const pageSize = opts.pageSize ?? 42;
    const params: Record<string, unknown> = {
      keyword,
      search_type: "bili_user",
      page,
      page_size: pageSize,
    };
    if (opts.order) {
      params["order"] = opts.order;
      params["order_sort"] = opts.orderSort ?? 0;
    }

    const data = (await client.request({
      url: "https://api.bilibili.com/x/web-interface/wbi/search/type",
      method: "GET",
      params,
      wbi: true,
    })) as { result?: SearchedUser[]; page?: { num?: number } };

    const users = (data.result ?? []).map((u) => ({
      ...u,
      upic: normalizeBiliUrl(u.upic),
    }));
    return {
      users,
      page,
      pageSize,
      hasMore: users.length >= pageSize,
    };
  }

  /** 获取用户信息（UID -> 昵称/头像/签名等）。 */
  async getInfo(): Promise<UserInfo> {
    const params: Record<string, unknown> = { mid: this.uid };
    const info = (await this.client.request({
      url: "https://api.bilibili.com/x/space/wbi/acc/info",
      method: "GET",
      params,
      wbi: true,
      dm: true,
    })) as UserInfo;
    return {
      ...info,
      face: normalizeBiliUrl(info.face),
      top_photo: normalizeBiliUrl(info.top_photo),
    };
  }

  /**
   * 获取用户投稿视频列表。
   * @param opts.pn 页码（1-based）
   * @param opts.ps 页大小（默认 30，该端点实际最大约 30）
   * @param opts.order 排序：pubdate=发布时间, click=播放量, stow=收藏数
   * @param opts.keyword 关键词过滤
   */
  async getVideos(
    opts: {
      pn?: number;
      ps?: number;
      order?: VideoOrder;
      keyword?: string;
      tid?: number;
    } = {},
  ): Promise<UserVideosResult> {
    const pn = opts.pn ?? 1;
    const ps = opts.ps ?? 30;
    const params: Record<string, unknown> = {
      mid: this.uid,
      ps,
      tid: opts.tid ?? 0,
      pn,
      keyword: opts.keyword ?? "",
      order: opts.order ?? "pubdate",
      order_avoided: true,
      platform: "web",
    };

    const data = (await this.client.request({
      url: "https://api.bilibili.com/x/space/wbi/arc/search",
      method: "GET",
      params,
      wbi: true,
      dm: true,
    })) as {
      list?: { vlist?: UserVideo[] };
      page?: { count?: number; pn?: number; ps?: number };
    };

    const videos = (data.list?.vlist ?? []).map((v) => ({
      ...v,
      pic: normalizeBiliUrl(v.pic),
    }));
    const total = data.page?.count ?? 0;
    return {
      videos,
      total,
      page: pn,
      pageSize: ps,
    };
  }

  /**
   * 获取用户的关注列表（即该用户关注了哪些 UP 主）。
   *
   * orderType 排序语义（与 bilibili 网页端「关注」页一致）：
   *   - "attention"：「最新关注」，按关注时间倒序（最新关注在前）
   *   - "default"：「最常访问」，bilibili 依据近期互动综合排序
   *
   * 需要登录（SESSDATA）。WBI 签名以防 -403。
   * @param opts.pn 页码（1-based）
   * @param opts.ps 页大小（默认 50，该端点最大约 50）
   * @param opts.orderType 排序方式
   */
  async getFollowings(
    opts: {
      pn?: number;
      ps?: number;
      orderType?: "attention" | "default";
    } = {},
  ): Promise<FollowingsResult> {
    const pn = opts.pn ?? 1;
    const ps = opts.ps ?? 50;
    const params: Record<string, unknown> = {
      vmid: this.uid,
      ps,
      pn,
    };
    if (opts.orderType === "attention") {
      params["order_type"] = "attention";
    }

    const data = (await this.client.request({
      url: "https://api.bilibili.com/x/relation/followings",
      method: "GET",
      params,
      wbi: true,
      verify: true,
    })) as { list?: Following[]; total?: number; total_relate?: number };

    const list = (data.list ?? []).map((f) => ({
      ...f,
      face: normalizeBiliUrl(f.face),
    }));
    const total = data.total ?? data.total_relate ?? list.length;
    return {
      list,
      total,
      page: pn,
      pageSize: ps,
    };
  }
}
