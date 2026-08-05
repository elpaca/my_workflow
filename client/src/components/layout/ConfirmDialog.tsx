/**
 * ConfirmDialog.tsx - 替代 window.confirm() 的模态确认框。
 *
 * 从 Zustand ui store 读取 confirmReq；用户选择后 resolve Promise。
 */
import { useUiStore } from "@/store/ui";

export function ConfirmDialog() {
  const req = useUiStore((s) => s.confirmReq);
  const resolve = useUiStore((s) => s.resolveConfirm);
  if (!req) return null;
  return (
    <div className="modal-overlay" onClick={() => resolve(false)}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-msg">{req.message}</div>
        <div className="row" style={{ justifyContent: "flex-end", gap: 8 }}>
          <button className="btn secondary sm" onClick={() => resolve(false)}>
            取消
          </button>
          <button
            className={`btn sm ${req.danger ? "danger" : ""}`}
            onClick={() => resolve(true)}
          >
            确认
          </button>
        </div>
      </div>
    </div>
  );
}
