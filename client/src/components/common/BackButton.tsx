/**
 * BackButton.tsx - 左上角返回按钮（macOS 原生 chevron-left）。
 *
 * 仅在存在浏览历史（上一页）时显示；直接打开 / 刷新本页时历史栈起点
 * idx 为 0，没有上一页可回，此时隐藏按钮。详情/表单页统一用它，
 * 保持与执行详情页一致的视觉。
 */
import { useState } from "react";
import { useNavigate } from "react-router-dom";

export function BackButton({ label = "返回" }: { label?: string }) {
  const navigate = useNavigate();
  // 组件挂载时判断一次：React Router v6 在 window.history.state 存
  // { usr, key, idx }；idx 为 0 表示本页是历史栈起点，没有上一页可回。
  const [hasHistory] = useState(() => {
    const state = window.history.state as { idx?: number } | null;
    return !!state && typeof state.idx === "number" && state.idx > 0;
  });
  if (!hasHistory) return null;
  return (
    <button
      className="icon-btn"
      onClick={() => navigate(-1)}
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
