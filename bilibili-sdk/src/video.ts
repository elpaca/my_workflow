/**
 * video.ts - 视频相关接口。
 *
 * 仿 Python bilibili-api video.py：
 *   - getInfo(bvid)       -> /x/web-interface/view        （无 WBI）
 *   - getPages(bvid)      -> /x/player/pagelist            （无 WBI）
 *   - getSubtitles(bvid)  -> /x/player/wbi/v2              （WBI + dm）
 *
 * 字幕获取流程：getInfo 拿 cid -> player/v2 拿 subtitle 列表 -> GET subtitle_url 拿 body。
 */

import { HttpClient } from "./http";
import type { VideoInfo, SubtitleEntry, SubtitleContent } from "./types";
import { isValidBvid, bvidToAid } from "./avbv";

/**
 * 规范化 bilibili 资源 URL（详见 user.ts 同名函数）。
 * `//host/...` -> `https://host/...`；`http://...` -> `https://...`。
 */
function normalizeBiliUrl(url: string): string {
  if (!url) return url;
  if (url.startsWith("//")) return "https:" + url;
  if (url.startsWith("http://")) return "https://" + url.slice(7);
  return url;
}

/** 字幕列表查询结果。 */
export interface SubtitleListResult {
  /** 视频首个分 P 的 cid（字幕列表基于此）。 */
  cid: number;
  /** 字幕条目。 */
  subtitles: SubtitleEntry[];
}

export class Video {
  private client: HttpClient;
  readonly bvid: string;
  /** aid。构造时由 bvidToAid 估算（对新 bvid 可能不准），getInfo 后用接口返回的真实值覆盖。 */
  aid: number;
  private infoCache: VideoInfo | null = null;

  constructor(client: HttpClient, bvid: string) {
    if (!isValidBvid(bvid)) {
      throw new Error(`无效的 bvid: ${bvid}`);
    }
    this.client = client;
    this.bvid = bvid;
    // 仅作初始估算；bilibili 对较新视频（aid 超过传统范围）启用了带校验位的新 bvid 编码，
    // 传统算法算出的 aid 可能与真实值不符。getInfo 后会用接口返回的真实 aid 覆盖。
    this.aid = bvidToAid(bvid);
  }

  /** 获取视频信息（含 cid、pages、stat）。结果会缓存。 */
  async getInfo(): Promise<VideoInfo> {
    if (this.infoCache) return this.infoCache;
    const data = (await this.client.request({
      url: "https://api.bilibili.com/x/web-interface/view",
      method: "GET",
      params: { bvid: this.bvid, aid: this.aid },
    })) as VideoInfo;
    // 用接口返回的真实 aid 覆盖估算值（修正新 bvid 算法偏差）
    this.aid = data.aid;
    const normalized: VideoInfo = {
      ...data,
      pic: normalizeBiliUrl(data.pic),
      owner: {
        ...data.owner,
        face: normalizeBiliUrl(data.owner?.face),
      },
    };
    this.infoCache = normalized;
    return normalized;
  }

  /** 获取首个分 P 的 cid（多数视频只有 1 P）。 */
  async getCid(pageIndex = 0): Promise<number> {
    const info = await this.getInfo();
    const page = info.pages[pageIndex];
    if (!page) {
      throw new Error(`分 P ${pageIndex} 不存在（共 ${info.pages.length} P）`);
    }
    return page.cid;
  }

  /**
   * 获取字幕列表（基于首个分 P）。
   * 需要登录（SESSDATA）才能拿到 AI 自动生成字幕。
   * @param pageIndex 分 P 索引（0-based）
   */
  async getSubtitles(pageIndex = 0): Promise<SubtitleListResult> {
    const cid = await this.getCid(pageIndex);
    const data = (await this.client.request({
      url: "https://api.bilibili.com/x/player/wbi/v2",
      method: "GET",
      params: {
        // 传 bvid（原始值，恒正确）。aid 在新 bvid 编码下可能算错，仅作辅助；
        // 实测部分视频仅凭 aid 会返回 -404「啥都木有」，bvid 必不可少。
        bvid: this.bvid,
        aid: this.aid,
        cid,
        isGaiaAvoided: false,
        web_location: 1315873,
      },
      wbi: true,
      dm: true,
    })) as {
      subtitle?: { subtitles?: SubtitleEntry[] };
    };
    const subtitles = data.subtitle?.subtitles ?? [];
    return { cid, subtitles };
  }

  /**
   * 获取指定字幕的内容（body 数组）。
   * @param subtitleUrl subtitle_url（// 开头的相对路径，会自动补 https:）
   */
  async fetchSubtitleContent(subtitleUrl: string): Promise<SubtitleContent> {
    let url = subtitleUrl;
    if (!url.startsWith("http")) {
      url = "https:" + url;
    }
    return (await this.client.request({
      url,
      method: "GET",
      raw: true,
    })) as SubtitleContent;
  }
}
