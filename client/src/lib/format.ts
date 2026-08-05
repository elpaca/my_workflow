/**
 * format.ts - 纯展示工具函数。
 */

/** ISO -> 本地可读时间；空值返回 "-"。 */
export function fmtTime(iso: string | null | undefined): string {
  if (!iso) return "-";
  try {
    return new Date(iso).toLocaleString("zh-CN", { hour12: false });
  } catch {
    return iso;
  }
}

/** 两个 ISO 时间之间的耗时，返回可读字符串（如 "0 秒"、"1 分 23 秒"）。 */
export function fmtDuration(
  startIso: string | null | undefined,
  endIso: string | null | undefined,
): string {
  if (!startIso || !endIso) return "-";
  try {
    const ms = new Date(endIso).getTime() - new Date(startIso).getTime();
    const totalSec = Math.max(0, Math.round(ms / 1000));
    if (totalSec < 60) return `${totalSec} 秒`;
    const min = Math.floor(totalSec / 60);
    const sec = totalSec % 60;
    if (totalSec < 3600) return `${min} 分 ${sec} 秒`;
    const hr = Math.floor(min / 60);
    const restMin = min % 60;
    return `${hr} 小时 ${restMin} 分`;
  } catch {
    return "-";
  }
}
