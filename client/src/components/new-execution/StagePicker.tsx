/**
 * StagePicker.tsx - 环节范围选择（卡片式，支持拖动划选连续范围）。
 *
 * - 默认由父组件全选所有环节。
 * - 单击卡片：切换单个环节。
 * - 按住左键拖动：划定连续范围（选中 [anchor, current]，其余取消），
 *   天然契合「连续子序列」约束。仅在真正拖到其它卡片后才进入预览态，
 *   避免单击时其余卡片闪烁。
 * - 卡片间以箭头连接，相邻选中环节的箭头高亮，体现工作「流」。
 * - 选中的环节需为工作流 stages 的连续子序列，否则高亮为红色
 *   （提交时服务端会 422）。
 */
import { Fragment, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import type { WorkflowStageSummary } from "@/api/types";

interface Props {
  stages: WorkflowStageSummary[];
  selected: string[];
  onChange: (selected: string[]) => void;
}

export function StagePicker({ stages, selected, onChange }: Props) {
  const contiguous = useMemo(() => {
    if (selected.length < 2) return true;
    const idxs = selected
      .map((id) => stages.findIndex((s) => s.id === id))
      .filter((i) => i >= 0)
      .sort((a, b) => a - b);
    return idxs.every((v, i) => i === 0 || v === idxs[i - 1]! + 1);
  }, [selected, stages]);

  // 拖动划选状态。dragRange 非 null 即处于拖动预览态（仅当已拖到其它卡片）。
  const [dragRange, setDragRange] = useState<{ from: number; to: number } | null>(null);
  const anchorRef = useRef<number | null>(null);
  const draggedRef = useRef(false);

  // 最新值快照，供只注册一次的 window mouseup 监听读取，规避闭包陈旧。
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const stagesRef = useRef(stages);
  stagesRef.current = stages;
  const dragRangeRef = useRef(dragRange);
  dragRangeRef.current = dragRange;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  // stages 变化（切换工作流）时清理残留拖动状态，避免 index 错位。
  useEffect(() => {
    anchorRef.current = null;
    draggedRef.current = false;
    setDragRange(null);
  }, [stages]);

  useEffect(() => {
    const onUp = () => {
      const anchor = anchorRef.current;
      if (anchor === null) return;
      const range = dragRangeRef.current;
      const st = stagesRef.current;
      if (draggedRef.current && range) {
        // 拖动：选中 [from, to] 连续范围，其余取消。
        const ids = st.slice(range.from, range.to + 1).map((s) => s.id);
        onChangeRef.current(ids);
      } else {
        // 单击：toggle anchor 卡片。
        const stage = st[anchor];
        if (stage) {
          const id = stage.id;
          const sel = selectedRef.current;
          if (sel.includes(id)) onChangeRef.current(sel.filter((s) => s !== id));
          else onChangeRef.current([...sel, id]);
        }
      }
      anchorRef.current = null;
      draggedRef.current = false;
      setDragRange(null);
    };
    window.addEventListener("mouseup", onUp);
    return () => window.removeEventListener("mouseup", onUp);
  }, []);

  const onMouseDown = (i: number, e: MouseEvent) => {
    if (e.button !== 0) return; // 仅左键
    anchorRef.current = i;
    draggedRef.current = false;
    // 不立即进入预览态，避免单击时其余卡片闪烁；待真正拖到其它卡片再预览。
    e.preventDefault(); // 防止拖动选中文本
  };

  const onMouseEnter = (i: number) => {
    if (anchorRef.current === null) return;
    if (i !== anchorRef.current) draggedRef.current = true;
    if (draggedRef.current) {
      const a = anchorRef.current;
      setDragRange({ from: Math.min(a, i), to: Math.max(a, i) });
    }
  };

  // 每个卡片的显示选中态：拖动预览态优先，否则用实际 selected。
  const selStates = stages.map((s, i) =>
    dragRange !== null
      ? i >= dragRange.from && i <= dragRange.to
      : selected.includes(s.id),
  );

  return (
    <>
      <div className="stage-picker">
        {stages.map((s, i) => (
          <Fragment key={s.id}>
            {i > 0 && (
              <span
                className={`sc-arrow${(selStates[i - 1] ?? false) && selStates[i] ? " active" : ""}`}
                aria-hidden="true"
              >
                {"\u2192"}
              </span>
            )}
            <div
              className={`stage-card${selStates[i] ? " selected" : ""}${
                dragRange === null && !contiguous && selStates[i] ? " invalid" : ""
              }`}
              onMouseDown={(e) => onMouseDown(i, e)}
              onMouseEnter={() => onMouseEnter(i)}
            >
              <span className="sc-idx">{i + 1}</span>
              <div className="sc-body">
                <div className="sc-name">{s.name || s.id}</div>
                <div className="sc-meta">
                  {s.name && <span className="mono">{s.id}</span>}
                  {s.name && <span className="muted">{" \u00b7 "}</span>}
                  <span className={`sc-type ${s.type}`}>{s.type}</span>
                </div>
              </div>
            </div>
          </Fragment>
        ))}
      </div>
      <div className="muted stage-picker-hint">
        拖动可划选连续范围，单击可切换单个；选中的环节需为连续子序列，否则提交时将报错。
      </div>
    </>
  );
}
