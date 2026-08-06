/**
 * WorkflowSelect.tsx - 自定义工作流下拉选择（替代原生 <select>）。
 *
 * 触发器样式与 input[type=text] 完全一致，避免原生 select 与文本框不对齐。
 * 下拉用 Portal 渲染到 body，不受父容器 overflow 裁剪，风格与批量表格的
 * 历史填充下拉（bg-history-dropdown）保持一致。
 *
 * 关闭时机：选中项 / 外部点击 / 滚动 / 缩放 / Esc。向下空间不足时向上弹出。
 */
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { wfDisplayName } from "@/lib/labels";
import type { WorkflowSummary } from "@/api/types";

interface Props {
  workflows: WorkflowSummary[];
  value: string;
  onChange: (id: string) => void;
  disabled?: boolean;
}

export function WorkflowSelect({ workflows, value, onChange, disabled }: Props) {
  const [open, setOpen] = useState(false);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);

  const selected = workflows.find((w) => w.id === value) ?? null;

  const openDropdown = () => {
    const el = triggerRef.current;
    if (!el) return;
    setRect(el.getBoundingClientRect());
    setOpen(true);
  };

  const toggle = () => (open ? setOpen(false) : openDropdown());

  // 关闭：外部点击 / 滚动 / 缩放 / Esc。点击在下拉项内不关闭（由项 onClick 处理）。
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node | null;
      if (!t) return;
      const inTrigger = triggerRef.current?.contains(t) ?? false;
      const inDropdown = dropdownRef.current?.contains(t) ?? false;
      if (!inTrigger && !inDropdown) setOpen(false);
    };
    const close = () => setOpen(false);
    const onScroll = (e: Event) => {
      // 下拉列表自身滚动不关闭（否则无法滚动查看长列表），仅外部滚动关闭
      const t = e.target as Node | null;
      if (t && dropdownRef.current && dropdownRef.current.contains(t)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onDown, true);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const pick = (id: string) => {
    onChange(id);
    setOpen(false);
    triggerRef.current?.focus();
  };

  const MAX_H = 240;
  let dropdownStyle: CSSProperties | null = null;
  if (rect) {
    const spaceBelow = window.innerHeight - rect.bottom;
    const openUp = spaceBelow < MAX_H && rect.top > spaceBelow;
    dropdownStyle = openUp
      ? { left: rect.left, bottom: window.innerHeight - rect.top, minWidth: rect.width }
      : { left: rect.left, top: rect.bottom, minWidth: rect.width };
  }

  return (
    <>
      <button
        type="button"
        ref={triggerRef}
        className={`wf-select${open ? " open" : ""}`}
        disabled={disabled}
        onClick={toggle}
      >
        <span className="wf-select-value">
          {selected
            ? `${wfDisplayName(selected.name, selected.id)} · ${selected.id} (${selected.stage_count} 环节)`
            : "请选择工作流"}
        </span>
        <span className="wf-select-caret" aria-hidden="true">
          {"\u25BE"}
        </span>
      </button>
      {open && dropdownStyle && (
        createPortal(
          <div className="wf-select-dropdown" ref={dropdownRef} style={dropdownStyle} role="listbox">
            {workflows.map((w) => (
              <button
                type="button"
                key={w.id}
                className={`wf-select-item${w.id === value ? " active" : ""}`}
                onClick={() => pick(w.id)}
                title={`${w.id} (${w.stage_count} 环节)`}
              >
                <span className="wf-select-item-name">
                  {wfDisplayName(w.name, w.id)}
                </span>
                <span className="wf-select-item-meta">
                  {"\u00b7"} {w.id} ({w.stage_count} 环节)
                </span>
              </button>
            ))}
          </div>,
          document.body,
        )
      )}
    </>
  );
}
