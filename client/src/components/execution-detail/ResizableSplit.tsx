/**
 * ResizableSplit.tsx - 可拖拽调节比例的分割容器。
 *
 * 隐形分隔条：平时完全透明，hover / 拖拽 / 聚焦时才显示一条 1px 细线，
 * 保持页面整洁的同时给出可交互的视觉提示。hit area 比视觉线更宽（7px），
 * 便于精确拖拽。
 *
 * 实现要点：
 *   - 拖拽用 window 级 pointermove/pointerup 监听（dragging 状态切换时挂/卸），
 *     而非 setPointerCapture：后者在拖到边界、指针移出分隔条等情况下可能漏掉
 *     pointerup，导致 dragging 卡在 true、蓝线常亮。window 监听保证拖动结束必触发。
 *   - 比例以 0-1 存储（首 pane 占比），窗口 resize 时按比例自适应。
 *   - 首/次 pane 均有像素级最小尺寸约束（minFirst/minSecond），拖拽时 clamp。
 *   - maxFirst（可选）：首 pane 最大尺寸（px），拖拽与初始化都不会超过--用于
 *     「首 pane 内容有限，往下拖到刚好容纳内容即停止，避免留白」的场景。
 *   - 拖拽期间给 body 设 cursor + user-select:none，防止选中页面文字。
 *   - 支持键盘：聚焦分隔条后用方向键微调（无障碍）。
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

/** 读取 localStorage 中的比例（0-1）；无效或不可用返回 null。 */
function readSavedRatio(key: string): number | null {
  try {
    const v = localStorage.getItem(key);
    if (v == null) return null;
    const n = Number(v);
    return Number.isFinite(n) && n > 0 && n < 1 ? n : null;
  } catch {
    return null;
  }
}

/** 写入比例到 localStorage；失败（如隐私模式）静默忽略。 */
function writeSavedRatio(key: string, ratio: number): void {
  try {
    localStorage.setItem(key, String(ratio));
  } catch {
    /* noop */
  }
}

interface ResizableSplitProps {
  /** 分割方向：vertical = 上下分割，horizontal = 左右分割。 */
  direction: "vertical" | "horizontal";
  /** 首（上 / 左）pane 初始占比，0-1。 */
  initialRatio?: number;
  /** 首 pane 最小尺寸（px）。 */
  minFirst?: number;
  /** 首 pane 最大尺寸（px）；拖拽与初始化都不会超过它。 */
  maxFirst?: number | undefined;
  /** 次 pane 最小尺寸（px）。 */
  minSecond?: number;
  /** 持久化 key：提供则把拖拽比例存入 localStorage，刷新 / 重新进入后恢复。 */
  storageKey?: string;
  className?: string;
  /** 恰好两个子元素：[首 pane, 次 pane]。 */
  children: [ReactNode, ReactNode];
}

export function ResizableSplit({
  direction,
  initialRatio = 0.4,
  minFirst = 80,
  maxFirst,
  minSecond = 140,
  storageKey,
  className,
  children,
}: ResizableSplitProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [ratio, setRatio] = useState(() =>
    storageKey ? (readSavedRatio(storageKey) ?? initialRatio) : initialRatio,
  );
  const [dragging, setDragging] = useState(false);

  const isVertical = direction === "vertical";

  const clampRatio = useCallback(
    (raw: number) => {
      const el = containerRef.current;
      if (!el) return raw;
      const rect = el.getBoundingClientRect();
      const size = isVertical ? rect.height : rect.width;
      if (size <= 0) return raw;
      const minRatio = Math.min(minFirst / size, 1);
      // 上限 = min(maxFirst, 1 - minSecond) 对应的比例；多个约束取最紧的。
      let maxRatio = 1;
      if (maxFirst != null) maxRatio = Math.min(maxRatio, maxFirst / size);
      maxRatio = Math.min(maxRatio, Math.max(1 - minSecond / size, 0));
      // 上限不应低于下限（min/max 冲突时以 min 为准）。
      const upper = Math.max(maxRatio, minRatio);
      return Math.max(minRatio, Math.min(upper, raw));
    },
    [isVertical, minFirst, maxFirst, minSecond],
  );

  // minFirst / maxFirst 变化时（含首次测得 maxFirst）重新 clamp 当前比例，
  // 保证初始或约束收紧时不会停留在违规比例上。
  useEffect(() => {
    setRatio((r) => clampRatio(r));
  }, [clampRatio]);

  // 持久化：拖拽中不写（频繁变化），拖拽结束（dragging->false）或键盘调节后写。
  // 读出的值仍受上面的 clamp 约束，内容变化导致 clamp 时也会更新存储。
  useEffect(() => {
    if (storageKey && !dragging) writeSavedRatio(storageKey, ratio);
  }, [ratio, dragging, storageKey]);

  // 拖拽：dragging 为 true 时在 window 上监听 pointermove/pointerup。
  // 用 window 而非 setPointerCapture，确保指针移出分隔条或拖到边界时仍能收到
  // pointerup，避免 dragging 状态残留导致蓝线常亮。
  useEffect(() => {
    if (!dragging) return;
    const onMove = (e: PointerEvent) => {
      const el = containerRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const offset = isVertical ? e.clientY - rect.top : e.clientX - rect.left;
      const size = isVertical ? rect.height : rect.width;
      if (size <= 0) return;
      setRatio(clampRatio(offset / size));
    };
    const onUp = () => setDragging(false);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, [dragging, isVertical, clampRatio]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      const step = 0.02;
      const decreaseKey = isVertical ? "ArrowUp" : "ArrowLeft";
      const increaseKey = isVertical ? "ArrowDown" : "ArrowRight";
      if (e.key === decreaseKey) {
        setRatio((r) => clampRatio(r - step));
        e.preventDefault();
      } else if (e.key === increaseKey) {
        setRatio((r) => clampRatio(r + step));
        e.preventDefault();
      }
    },
    [isVertical, clampRatio],
  );

  // 拖拽期间禁止 body 选中文本、统一光标样式。
  useEffect(() => {
    if (!dragging) return;
    const body = document.body;
    const prevCursor = body.style.cursor;
    const prevSelect = body.style.userSelect;
    body.style.cursor = isVertical ? "row-resize" : "col-resize";
    body.style.userSelect = "none";
    return () => {
      body.style.cursor = prevCursor;
      body.style.userSelect = prevSelect;
    };
  }, [dragging, isVertical]);

  return (
    <div
      ref={containerRef}
      className={[
        "resizable-split",
        isVertical ? "vertical" : "horizontal",
        dragging ? "dragging" : "",
        className ?? "",
      ]
        .filter(Boolean)
        .join(" ")}
    >
      <div className="resizable-pane resizable-pane-first" style={{ flexBasis: `${ratio * 100}%` }}>
        {children[0]}
      </div>
      <div
        className={["resizable-handle", isVertical ? "vertical" : "horizontal", dragging ? "dragging" : ""]
          .filter(Boolean)
          .join(" ")}
        role="separator"
        aria-orientation={isVertical ? "vertical" : "horizontal"}
        aria-valuenow={Math.round(ratio * 100)}
        aria-valuemin={0}
        aria-valuemax={100}
        tabIndex={0}
        onPointerDown={(e) => {
          // 仅响应主键；preventDefault 阻止聚焦分隔条（避免拖拽后残留焦点）。
          if (e.button !== 0) return;
          e.preventDefault();
          setDragging(true);
        }}
        onKeyDown={handleKeyDown}
      />
      <div className="resizable-pane resizable-pane-second" style={{ flex: 1 }}>
        {children[1]}
      </div>
    </div>
  );
}
