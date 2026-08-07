/**
 * types.ts - SDK 共享类型定义。
 *
 * 这些类型对应 bilibili API 返回的 JSON 结构（已脱壳：只含 data 字段）。
 * 字段命名与上游 API 完全一致（snake_case / 混合）。
 */

/** 凭据：bilibili 登录态 cookie。最关键的是 sessdata（获取 AI 字幕必需）。 */
export interface CredentialLike {
  sessdata?: string;
  bili_jct?: string;
  dedeuserid?: string;
  buvid3?: string;
  buvid4?: string;
  buvid_fp?: string;
  bili_ticket?: string;
}

/** 搜索用户结果项（/x/web-interface/wbi/search/type, search_type=bili_user）。 */
export interface SearchedUser {
  mid: number;
  uname: string;
  usign: string;
  fans: number;
  videos: number;
  upic: string;
  level: number;
  is_live: number;
  is_upuser: number;
  official_verify?: { type: number; desc: string };
  relation?: number;
}

/** 用户信息（/x/space/wbi/acc/info）。 */
export interface UserInfo {
  mid: number;
  name: string;
  face: string;
  sign: string;
  level: number;
  sex: string;
  birthday: string;
  top_photo: string;
  official?: { role: number; title: string; desc: string; type: number };
  vip?: { type: number; status: number; due_date: number; label?: { text?: string } };
}

/** 用户投稿视频列表项（/x/space/wbi/arc/search 的 vlist）。 */
export interface UserVideo {
  bvid: string;
  aid: number;
  title: string;
  pic: string;
  /** 发布时间戳（秒）。注意：arc/search 的 vlist 用 created 字段，pubdate 不存在。 */
  created: number;
  pubdate?: number;
  play: number;
  video_review: number;
  review: number;
  favorites: number;
  description: string;
  length: string; // "MM:SS"
  comment: number;
  typeid: number;
  typename: string;
  author: string;
  mid: number;
}

/** 关注关系属性位（attribute 字段）：0=未关注, 2=普通关注, 6=互相关注。特别关注由 special 字段标识。 */
export type RelationAttribute = 0 | 2 | 6;

/** 关注列表项（/x/relation/followings 的 list[]）。 */
export interface Following {
  mid: number;
  uname: string;
  face: string;
  sign: string;
  /** 关注属性：0=未关注, 2=普通关注, 6=互相关注。特别关注看 special 字段。 */
  attribute: number;
  /** 关注时间戳（秒）。 */
  mtime: number;
  /** 是否特别关注（1=是）。 */
  special: number;
  /** 分组标签 id（null=未分组）。 */
  tag: number | null;
  face_nft: number;
  official_verify?: { type: number; desc: string };
  vip?: { type: number; status: number; due_date: number; label?: { text?: string } };
}

/** 视频分 P（/x/web-interface/view 的 pages[]）。 */
export interface VideoPage {
  cid: number;
  page: number;
  part: string;
  duration: number;
  weblink: string;
}

/** 视频信息（/x/web-interface/view）。 */
export interface VideoInfo {
  bvid: string;
  aid: number;
  title: string;
  pic: string;
  pubdate: number;
  ctime: number;
  desc: string;
  duration: number;
  cid: number; // 首个分 P 的 cid
  videos: number; // 分 P 数
  tid: number;
  tname: string;
  owner: { mid: number; name: string; face: string };
  stat: {
    view: number;
    danmaku: number;
    reply: number;
    favorite: number;
    coin: number;
    share: number;
    like: number;
  };
  pages: VideoPage[];
}

/** 字幕条目（/x/player/wbi/v2 返回 data.subtitle.subtitles[]）。 */
export interface SubtitleEntry {
  /** 语言代码：zh-CN（中文简体手动）、ai-zh（中文 AI 自动生成）等。 */
  lan: string;
  /** 展示名，如「中文（自动生成）」「中文（简体）」。 */
  lan_doc: string;
  /** 字幕内容 URL，相对路径以 // 开头，需补 https:。 */
  subtitle_url: string;
  /** AI 类型：1=AI 生成，0/缺省=人工。 */
  ai_type?: number;
}

/** 字幕内容 JSON 的 body 单项。 */
export interface SubtitleBodyItem {
  from: number;
  to: number;
  content: string;
  location?: number;
}

/** 字幕内容 JSON（直接 GET subtitle_url 返回）。 */
export interface SubtitleContent {
  body: SubtitleBodyItem[];
  font_size?: number;
  font_color?: string;
  background_alpha?: number;
  background_color?: string;
}

/** 投稿排序方式。 */
export type VideoOrder = "pubdate" | "stow" | "click";
/** 用户搜索结果排序方式。 */
export type UserSearchOrder = "fans" | "level";

/** 字幕语言偏好（用于自动选择）。 */
export const SUBTITLE_LANG_PREFERENCE = [
  "ai-zh", // 中文 AI 自动生成（最优先）
  "zh-CN", // 中文简体（人工）
  "zh-Hans",
  "zh-Hans-CN",
  "zh", // 其它以 zh 开头的
] as const;

/** SDK 错误，携带 bilibili 业务 code 与 message。 */
export class BilibiliApiError extends Error {
  constructor(
    message: string,
    readonly code: number,
    readonly data?: unknown,
  ) {
    super(message);
    this.name = "BilibiliApiError";
  }
}

/** 网络错误（HTTP 非 200、fetch 失败等）。 */
export class BilibiliNetworkError extends Error {
  constructor(
    message: string,
    readonly statusCode?: number,
  ) {
    super(message);
    this.name = "BilibiliNetworkError";
  }
}
