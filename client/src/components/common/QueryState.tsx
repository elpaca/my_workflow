/**
 * QueryState.tsx - 统一处理 loading / error 展示。
 *
 * 消除各视图重复的"加载中…"与 error-banner 手写。
 * children 仅在 data 存在时渲染。
 */
import type { ReactNode } from "react";

interface Props<T> {
  isLoading: boolean;
  error: unknown;
  data: T | undefined;
  /** 空数据时的提示（data 存在但为空数组等）。 */
  empty?: boolean;
  emptyText?: string;
  children: (data: T) => ReactNode;
}

export function QueryState<T>({
  isLoading,
  error,
  data,
  empty,
  emptyText = "暂无数据",
  children,
}: Props<T>) {
  if (isLoading && data === undefined) {
    return <div className="empty">加载中…</div>;
  }
  if (error) {
    const msg = error instanceof Error ? error.message : String(error);
    return <div className="error-banner">{msg}</div>;
  }
  if (data === undefined) return null;
  if (empty) return <div className="empty">{emptyText}</div>;
  return <>{children(data)}</>;
}
