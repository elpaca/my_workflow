/**
 * index.ts - bilibili SDK 公共导出。
 *
 * 两种用法：
 *   1. 底层：new HttpClient(credential) + new User(client, uid) / new Video(client, bvid)
 *   2. 便捷：new BilibiliClient(credential) 汇总常用方法
 */

export { Credential } from "./credential";
export { HttpClient, type RequestOptions } from "./http";
export { User, type SearchUsersResult, type UserVideosResult, type FollowingsResult } from "./user";
export { Video, type SubtitleListResult } from "./video";
export {
  downloadSubtitle,
  isAiSubtitle,
  isChinese,
  pickSubtitle,
} from "./subtitle";
export { toAss, toSrt, toJson, type AssOptions } from "./ass";
export { aidToBvid, bvidToAid, isValidBvid } from "./avbv";
export { encWbi, getMixinKey, extractKeys } from "./wbi";
export {
  getChromeCookies,
  getBilibiliCredentialFromChrome,
  type ChromeCookieOptions,
} from "./chrome_cookies";

export {
  BilibiliApiError,
  BilibiliNetworkError,
  SUBTITLE_LANG_PREFERENCE,
  type CredentialLike,
  type SearchedUser,
  type UserInfo,
  type UserVideo,
  type Following,
  type VideoPage,
  type VideoInfo,
  type SubtitleEntry,
  type SubtitleBodyItem,
  type SubtitleContent,
  type VideoOrder,
  type UserSearchOrder,
} from "./types";

import { Credential } from "./credential";
import { HttpClient } from "./http";
import { User } from "./user";
import { Video } from "./video";
import { downloadSubtitle } from "./subtitle";
import type { CredentialLike } from "./types";

/**
 * 便捷客户端：聚合 User / Video 常用操作，共享 HttpClient 与 WBI 缓存。
 */
export class BilibiliClient {
  readonly http: HttpClient;

  constructor(credential: CredentialLike = {}) {
    this.http = new HttpClient(credential);
  }

  /** 更新凭据（清空 WBI 缓存）。 */
  setCredential(cred: CredentialLike): void {
    this.http.setCredential(cred);
  }

  getCredential(): Credential {
    return this.http.getCredential();
  }

  /** 搜索用户（模糊）。 */
  searchUsers(
    keyword: string,
    opts?: {
      page?: number;
      order?: "fans" | "level";
      orderSort?: 0 | 1;
      pageSize?: number;
    },
  ) {
    return User.search(this.http, keyword, opts);
  }

  /** 获取用户对象。 */
  user(uid: number): User {
    return new User(this.http, uid);
  }

  /** 获取视频对象。 */
  video(bvid: string): Video {
    return new Video(this.http, bvid);
  }

  /**
   * 一键下载视频字幕（按偏好选语言）。
   * @returns 字幕条目 + 内容；无字幕返回 null。
   */
  downloadSubtitle(
    bvid: string,
    opts?: { lan?: string; pageIndex?: number },
  ) {
    return downloadSubtitle(new Video(this.http, bvid), opts);
  }
}
