/**
 * BackButton.tsx - 左上角返回按钮（macOS 原生 chevron-left）。
 *
 * 显隐只取决于当前路由历史链是否还有上级（useCanBack = 当前链游标 > 0）；
 * 点击 = useNav().back()（链上游标回退一格）。不再 hack window.history.state.idx。
 */
import { useCanBack, useNav } from "@/lib/nav";

export function BackButton({ label = "返回" }: { label?: string }) {
  const nav = useNav();
  const canBack = useCanBack();
  if (!canBack) return null;
  return (
    <button
      className="icon-btn"
      onClick={() => nav.back()}
      title={label}
      aria-label={label}
    >
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path
          d="M10 3L5 8l5 5"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </button>
  );
}
