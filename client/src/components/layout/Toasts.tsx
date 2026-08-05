/**
 * Toasts.tsx - 全局 toast 通知容器。
 *
 * 替代原 alert()/confirm() 的错误反馈方式。
 * 从 Zustand ui store 读取 toast 队列，点击即消失。
 */
import { useUiStore } from "@/store/ui";

export function Toasts() {
  const toasts = useUiStore((s) => s.toasts);
  const dismiss = useUiStore((s) => s.dismissToast);
  if (toasts.length === 0) return null;
  return (
    <div className="toast-stack">
      {toasts.map((t) => (
        <div
          key={t.id}
          className={`toast ${t.kind}`}
          onClick={() => dismiss(t.id)}
        >
          {t.message}
        </div>
      ))}
    </div>
  );
}
