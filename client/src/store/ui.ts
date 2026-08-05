/**
 * ui.ts - 客户端 UI 状态（Zustand）。
 *
 * 仅放"纯客户端、非服务端数据"的 UI 状态：
 *   - 执行列表筛选条件（workflow_id / status）
 *   - toast 通知队列
 *
 * 服务端数据（workflows/executions/logs）一律走 React Query，不进这里。
 */

import { create } from "zustand";

export interface ExecFilter {
  workflow_id: string;
  status: string;
}

export interface Toast {
  id: number;
  kind: "info" | "success" | "error";
  message: string;
}

/** 确认对话框请求（一次只一个）。 */
export interface ConfirmRequest {
  message: string;
  danger?: boolean;
  resolve: (ok: boolean) => void;
}

interface UiState {
  // 执行列表筛选
  execFilter: ExecFilter;
  setExecFilter: (patch: Partial<ExecFilter>) => void;

  // toast
  toasts: Toast[];
  pushToast: (kind: Toast["kind"], message: string) => void;
  dismissToast: (id: number) => void;

  // 确认对话框
  confirmReq: ConfirmRequest | null;
  confirm: (message: string, danger?: boolean) => Promise<boolean>;
  resolveConfirm: (ok: boolean) => void;
}

let toastSeq = 0;

export const useUiStore = create<UiState>((set, get) => ({
  execFilter: { workflow_id: "", status: "" },
  setExecFilter: (patch) =>
    set((s) => ({ execFilter: { ...s.execFilter, ...patch } })),

  toasts: [],
  pushToast: (kind, message) => {
    const id = ++toastSeq;
    set((s) => ({ toasts: [...s.toasts, { id, kind, message }] }));
    // 3.5s 后自动移除
    setTimeout(() => {
      set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
    }, 3500);
  },
  dismissToast: (id) =>
    set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),

  confirmReq: null,
  confirm: (message, danger) =>
    new Promise<boolean>((resolve) => {
      const req: ConfirmRequest = { message, resolve };
      if (danger) req.danger = danger;
      set({ confirmReq: req });
    }),
  resolveConfirm: (ok) => {
    const req = get().confirmReq;
    set({ confirmReq: null });
    req?.resolve(ok);
  },
}));
