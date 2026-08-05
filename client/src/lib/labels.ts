/**
 * labels.ts - 状态文案常量。
 */

export const STATUS_LABELS: Record<string, string> = {
  pending: "等待",
  running: "运行中",
  completed: "完成",
  failed: "失败",
  cancelled: "已取消",
  skipped: "跳过",
};

export function statusLabel(status: string): string {
  return STATUS_LABELS[status] ?? status;
}

/**
 * 工作流显示名：优先 name（展示名），缺失时回退 id（标识符）。
 * 对应设计文档「显示时优先展示 name，其次展示 id」。
 */
export function wfDisplayName(
  name: string | null | undefined,
  id: string,
): string {
  return name && name.trim() ? name : id;
}
