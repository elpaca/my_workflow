/**
 * subtitle.ts - 字幕选择与转换辅助。
 *
 * 提供按语言偏好选择字幕、批量下载字幕内容的便捷方法。
 * 纯逻辑模块，不涉及文件 IO。
 */

import { Video } from "./video";
import {
  SUBTITLE_LANG_PREFERENCE,
  type SubtitleContent,
  type SubtitleEntry,
} from "./types";

/** 字幕语言是否为中文。 */
export function isChinese(lan: string): boolean {
  return lan === "ai-zh" || lan.startsWith("zh");
}

/** 字幕是否为 AI 自动生成。优先看 lan 前缀（ai-），ai_type 字段不可靠。 */
export function isAiSubtitle(entry: SubtitleEntry): boolean {
  if (entry.lan.startsWith("ai-")) return true;
  if (entry.ai_type !== undefined) return entry.ai_type === 1;
  return false;
}

/**
 * 按偏好从字幕列表中选择一条。
 * 优先级：ai-zh > zh-CN > zh-Hans* > zh* > 列表首条。
 * @returns 选中的字幕条目；列表为空返回 null。
 */
export function pickSubtitle(
  subtitles: SubtitleEntry[],
): SubtitleEntry | null {
  if (subtitles.length === 0) return null;
  for (const pref of SUBTITLE_LANG_PREFERENCE) {
    const found = subtitles.find((s) => s.lan === pref);
    if (found) return found;
  }
  // 兜底：任意 zh 开头
  const zh = subtitles.find((s) => isChinese(s.lan));
  if (zh) return zh;
  // 最后兜底：首条
  return subtitles[0]!;
}

/**
 * 下载视频字幕并返回内容。
 * 自动按偏好选择字幕语言；无字幕返回 null。
 */
export async function downloadSubtitle(
  video: Video,
  opts: {
    lan?: string;
    pageIndex?: number;
  } = {},
): Promise<{ entry: SubtitleEntry; content: SubtitleContent } | null> {
  const { subtitles } = await video.getSubtitles(opts.pageIndex ?? 0);
  if (subtitles.length === 0) return null;

  let entry: SubtitleEntry | null;
  if (opts.lan) {
    entry = subtitles.find((s) => s.lan === opts.lan) ?? null;
  } else {
    entry = pickSubtitle(subtitles);
  }
  if (!entry) return null;

  const content = await video.fetchSubtitleContent(entry.subtitle_url);
  return { entry, content };
}
