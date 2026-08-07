/**
 * useDragSelect.ts - 鼠标拖动框选多选 hook。
 *
 * 用法：把 onMouseDown 绑到可框选容器（网格 / 列表）上，容器需 position:relative，
 * 内部每个可选卡片带 data-id 属性。拖动空白区域时绘制选框并实时选中相交卡片。
 *
 * 交互：
 *   - 在空白区域按下左键拖动 -> 框选（替换当前选择）
 *   - 按住 Shift 拖动 -> 在原有选择基础上追加相交项
 *   - 在空白区域单击（未拖动）-> 清空选择
 *   - 在卡片上按下 -> 不启动框选（交给卡片自身的点击 toggle）
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { RefObject, MutableRefObject, MouseEvent as ReactMouseEvent } from "react";

interface DragRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export function useDragSelect(opts: {
  containerRef: RefObject<HTMLDivElement>;
  selectedRef: MutableRefObject<Set<string>>;
  setSelected: (next: Set<string>) => void;
  /** 可选卡片选择器（默认 [data-id]）。 */
  cardSelector?: string;
  /** 启动拖拽的最小位移阈值（px），低于此视为单击。 */
  threshold?: number;
}) {
  const [dragRect, setDragRect] = useState<DragRect | null>(null);
  const cardSelector = opts.cardSelector ?? "[data-id]";
  const threshold = opts.threshold ?? 4;

  const drag = useRef({
    active: false,
    startX: 0,
    startY: 0,
    shift: false,
    base: new Set<string>(),
    moved: false,
  });

  const onMouseMove = useCallback(
    (e: MouseEvent) => {
      const d = drag.current;
      if (!d.active) return;
      const container = opts.containerRef.current;
      if (!container) return;

      const dx = e.clientX - d.startX;
      const dy = e.clientY - d.startY;
      if (!d.moved && Math.hypot(dx, dy) < threshold) return;
      d.moved = true;

      const cRect = container.getBoundingClientRect();
      // 选框坐标转为容器相对（容器 position:relative；cRect.top 在滚动祖先滚动
      // 时为负，clientY - cRect.top 即容器内容坐标，自动跟随滚动）。
      setDragRect({
        left: Math.min(d.startX, e.clientX) - cRect.left,
        top: Math.min(d.startY, e.clientY) - cRect.top,
        width: Math.abs(dx),
        height: Math.abs(dy),
      });

      // 相交判定（均在视口坐标下）
      const selLeft = Math.min(d.startX, e.clientX);
      const selTop = Math.min(d.startY, e.clientY);
      const selRight = Math.max(d.startX, e.clientX);
      const selBottom = Math.max(d.startY, e.clientY);
      const hit = new Set<string>();
      const cards = container.querySelectorAll<HTMLElement>(cardSelector);
      cards.forEach((el) => {
        const r = el.getBoundingClientRect();
        if (
          r.right >= selLeft &&
          r.left <= selRight &&
          r.bottom >= selTop &&
          r.top <= selBottom
        ) {
          const id = el.dataset.id;
          if (id) hit.add(id);
        }
      });

      if (d.shift) {
        const next = new Set(d.base);
        hit.forEach((id) => next.add(id));
        opts.setSelected(next);
      } else {
        opts.setSelected(hit);
      }
    },
    [opts, cardSelector, threshold],
  );

  const onMouseUp = useCallback(() => {
    const d = drag.current;
    if (!d.active) return;
    d.active = false;
    // 空白处单击（未超过阈值位移）：清空选择
    if (!d.moved) {
      opts.setSelected(new Set());
    }
    setDragRect(null);
    window.removeEventListener("mousemove", onMouseMove);
    window.removeEventListener("mouseup", onMouseUp);
  }, [onMouseMove, opts]);

  const onMouseDown = useCallback(
    (e: ReactMouseEvent) => {
      if (e.button !== 0) return;
      const target = e.target as HTMLElement;
      // 点在卡片上不启动框选（交给卡片 toggle）
      if (target.closest(cardSelector)) return;
      const container = opts.containerRef.current;
      if (!container) return;
      e.preventDefault();
      drag.current = {
        active: true,
        startX: e.clientX,
        startY: e.clientY,
        shift: e.shiftKey,
        base: new Set(opts.selectedRef.current),
        moved: false,
      };
      window.addEventListener("mousemove", onMouseMove);
      window.addEventListener("mouseup", onMouseUp);
    },
    [onMouseMove, onMouseUp, opts, cardSelector],
  );

  // 卸载时清理监听
  useEffect(() => {
    return () => {
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
    };
  }, [onMouseMove, onMouseUp]);

  return { dragRect, onMouseDown };
}
