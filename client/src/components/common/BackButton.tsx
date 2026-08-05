/**
 * BackButton.tsx - 左上角返回按钮（macOS 原生 chevron-left）。
 *
 * 优先返回浏览历史的上一页（如从工作流详情进新建执行 -> 返回详情）；
 * 直接打开 / 刷新本页时无上一页（history idx 为 0），回退到传入的默认页。
 * 详情/表单页统一用它，保持与执行详情页一致的视觉。
 */
import { useNavigate } from "react-router-dom";

export function BackButton({
  to,
  label = "返回",
}: {
  to: string;
  label?: string;
}) {
  const navigate = useNavigate();
  return (
    <button
      className="icon-btn"
      onClick={() => {
        // React Router v6 在 window.history.state 存 { usr, key, idx }；
        // idx 为 0 表示本页是历史栈起点，没有上一页可回。
        const state = window.history.state as { idx?: number } | null;
        if (state && typeof state.idx === "number" && state.idx > 0) navigate(-1);
        else navigate(to);
      }}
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
