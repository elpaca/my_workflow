/**
 * StatusBadge.tsx - 状态徽标。
 */
import { statusLabel } from "@/lib/labels";

export function StatusBadge({ status }: { status: string }) {
  return <span className={`badge ${status}`}>{statusLabel(status)}</span>;
}
