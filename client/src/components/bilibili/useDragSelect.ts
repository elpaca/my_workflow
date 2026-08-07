/**
 * useDragSelect.ts - 鼠标拖动框选多选 hook。
 *
 * 用法：把 onMouseDown 绑到可框选容器（网格 / 列表）上，容器需 position:relative，
 * 内部每个可选卡片带 data-id 属性。拖动空白区域时绘制选框并实时选中相交卡片。
 *
 * 交互：
 *   - 在空白区域或卡片上按下左键拖动 -> 框选（替换当前选择）
 *   - 按住 Shift 拖动 -> 在原有选择基础上追加相交项
 *   - 在空白区域单击（未拖动）-> 清空选择
 *   - 在卡片上单击（未拖动）-> 交给卡片自身 onClick toggle
 *   - 发生拖动后抑制紧随的 click，避免误触发卡片 onClick
 *
 * 实现要点：opts 是调用方内联传入的新对象（每次渲染都变），若放进 useCallback
 * 依赖，onMouseMove/onMouseUp 每帧重建；而 cleanup effect 又会在重建时
 * removeEventListener 掉 mousedown 时挂的监听 -> 拖动一帧就失效（蓝框卡住）。
 * 故用 optsRef 持有最新 opts，回调保持稳定身份，挂上的 window 监听不受 re-render 影响。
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

  // 持有最新 opts，供稳定回调读取（不进依赖，避免回调每帧重建）。
  const optsRef = useRef(opts);
  optsRef.current = opts;

  const drag = useRef({
    active: false,
    startX: 0,
    startY: 0,
    shift: false,
    base: new Set<string>(),
    moved: false,
    startedOnCard: false,
  });

  const onMouseMove = useCallback((e: MouseEvent) => {
    const o = optsRef.current;
    const d = drag.current;
    if (!d.active) return;
    const container = o.containerRef.current;
    if (!container) return;
    const cardSelector = o.cardSelector ?? "[data-id]";
    const threshold = o.threshold ?? 4;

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
      o.setSelected(next);
    } else {
      o.setSelected(hit);
    }
  }, []);

  // 拖动结束后抑制紧随的 click 事件：否则当拖动起止于同一卡片时，
  // click 会落在卡片上触发其 onClick（误 toggle）。用捕获阶段监听一次
  // 并 stopPropagation，在事件到达 React 根监听（冒泡）前吞掉。
  const suppressNextClick = useCallback(() => {
    const handler = (ev: MouseEvent) => {
      ev.preventDefault();
      ev.stopPropagation();
      window.removeEventListener("click", handler, true);
    };
    window.addEventListener("click", handler, true);
  }, []);

  const onMouseUp = useCallback(() => {
    const o = optsRef.current;
    const d = drag.current;
    if (!d.active) return;
    d.active = false;
    if (!d.moved) {
      // 单击（未拖动）：空白处清空选择；卡片上不干预，交给卡片 onClick
      if (!d.startedOnCard) o.setSelected(new Set());
    } else {
      // 发生了拖动：吞掉紧随的 click，避免误触发卡片 onClick
      suppressNextClick();
    }
    setDragRect(null);
    window.removeEventListener("mousemove", onMouseMove);
    window.removeEventListener("mouseup", onMouseUp);
  }, [onMouseMove, suppressNextClick]);

  const onMouseDown = useCallback(
    (e: ReactMouseEvent) => {
      if (e.button !== 0) return;
      const o = optsRef.current;
      const container = o.containerRef.current;
      if (!container) return;
      // 始终阻止默认（防止拖动选中文字 / 拖出图片鬼影）。即便落在卡片上也
      // 阻止--click 仍会正常触发，卡片 onClick 照常 toggle。
      e.preventDefault();
      const cardSelector = o.cardSelector ?? "[data-id]";
      const target = e.target as HTMLElement;
      const cardEl = target.closest<HTMLElement>(cardSelector);
      drag.current = {
        active: true,
        startX: e.clientX,
        startY: e.clientY,
        shift: e.shiftKey,
        base: new Set(o.selectedRef.current),
        moved: false,
        startedOnCard: !!cardEl,
      };
      window.addEventListener("mousemove", onMouseMove);
      window.addEventListener("mouseup", onMouseUp);
    },
    [onMouseMove, onMouseUp],
  );

  // 卸载时清理监听（回调身份稳定，仅卸载时执行）
  useEffect(() => {
    return () => {
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
    };
  }, [onMouseMove, onMouseUp]);

  return { dragRect, onMouseDown };
}
