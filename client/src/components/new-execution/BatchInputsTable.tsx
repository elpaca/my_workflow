/**
 * BatchInputsTable.tsx - 批量执行输入参数表格编辑器（Excel 风格）。
 *
 * 列 = 输入参数 key（可增删），行 = 一次执行。
 *
 * 交互：
 * - 紧凑网格 + 行号槽 + 单元格选中高亮（类 Excel）。
 * - 拖入多个文件至「某个单元格」：该格填第一个文件，其余文件在其下
 *   自动扩展成多行（路径填入同一列）--适合「一批字幕文件 -> 一批执行」。
 * - 填充柄（选中单元格右下角小方块）：拖动可把源值向下/上填充到划过
 *   的行；双击则填充到表格最末有数据的行。纯数字按 +1 递增，文本则复制。
 * - Enter 跳到下一行（末行自动新增）。
 *
 * 受控组件：columns / rows 由父组件持有，便于提交时收集。
 */
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type DragEvent,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { getHistory } from "@/lib/inputHistory";

interface Props {
  workflowId: string;
  columns: string[];
  rows: string[][];
  onColumnsChange: (columns: string[]) => void;
  onRowsChange: (rows: string[][]) => void;
}

interface CellPos {
  row: number;
  col: number;
}
interface FillDrag {
  startRow: number;
  col: number;
  endRow: number;
}

/** 把行补齐 / 截断到指定列数（不修改原数组）。 */
function padRow(r: string[], len: number): string[] {
  const copy = [...r];
  while (copy.length < len) copy.push("");
  return copy.slice(0, len);
}

/** 填充值：纯整数按行偏移递增，其余原样复制（贴近 Excel 单格填充）。 */
function fillValue(src: string, offset: number): string {
  if (/^-?\d+$/.test(src)) {
    const n = parseInt(src, 10);
    return String(n + offset);
  }
  return src;
}

function resolveDroppedPath(file: File): string {
  if (window.api && typeof window.api.getPathForFile === "function") {
    try {
      return window.api.getPathForFile(file) || "";
    } catch {
      /* fallthrough */
    }
  }
  return "";
}

interface HistoryDropdownProps {
  anchorRect: DOMRect;
  filter: string;
  items: string[];
  onPick: (v: string) => void;
  /** 根元素 ref：供父组件判断 scroll 事件是否源自下拉内部（内部滚动不关闭）。 */
  rootRef: RefObject<HTMLDivElement>;
}

/**
 * 历史填充下拉：以 Portal 渲染到 body，避免被表格容器的 overflow:auto 裁剪。
 * 向下空间不足时自动向上弹出。项 onMouseDown preventDefault 以保持 input 聚焦
 * （避免触发 onBlur 关闭），点击即填入当前格。
 */
function HistoryDropdown({
  anchorRect,
  filter,
  items,
  onPick,
  rootRef,
}: HistoryDropdownProps) {
  const f = filter.trim().toLowerCase();
  const filtered = f
    ? items.filter((it) => it.toLowerCase().includes(f))
    : items;
  const MAX_H = 240;
  const spaceBelow = window.innerHeight - anchorRect.bottom;
  const openUp = spaceBelow < MAX_H && anchorRect.top > spaceBelow;
  const style: CSSProperties = openUp
    ? { left: anchorRect.left, bottom: window.innerHeight - anchorRect.top }
    : { left: anchorRect.left, top: anchorRect.bottom };
  return createPortal(
    <div className="bg-history-dropdown" style={style} ref={rootRef}>
      {filtered.length === 0 ? (
        <div className="bg-history-empty">无匹配历史</div>
      ) : (
        filtered.map((it) => (
          <button
            type="button"
            key={it}
            className="bg-history-item"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onPick(it)}
            title={it}
          >
            {it}
          </button>
        ))
      )}
    </div>,
    document.body,
  );
}

export function BatchInputsTable({
  workflowId,
  columns,
  rows,
  onColumnsChange,
  onRowsChange,
}: Props) {
  const tableRef = useRef<HTMLTableElement>(null);
  // 选中单元格（聚焦即选中，失焦不清除，便于点填充柄）
  const [selected, setSelected] = useState<CellPos | null>(null);
  // 文件拖入悬停高亮
  const [dragOver, setDragOver] = useState<CellPos | null>(null);
  // 填充柄拖动状态（state 仅用于渲染高亮；ref 供 document 监听器读取）
  const [fillDrag, setFillDrag] = useState<FillDrag | null>(null);
  const fillDragRef = useRef<FillDrag | null>(null);
  // Enter 末行新增后，待聚焦的目标格
  const pendingFocusRef = useRef<CellPos | null>(null);
  // 历史填充下拉（聚焦单元格时按 当前列 key 查历史弹出）
  const [dropdown, setDropdown] = useState<{
    row: number;
    col: number;
    rect: DOMRect;
  } | null>(null);
  // 下拉根元素 ref：判断 scroll 是否源自下拉内部（内部滚动不关闭，仅外部滚动 / 缩放关闭）
  const dropdownElRef = useRef<HTMLDivElement>(null);

  // 历史下拉打开时，外部滚动 / 窗口尺寸变化即关闭（anchor 位置已失效）。
  // 下拉列表自身的滚动不关闭（否则无法滚动查看长历史）。
  useEffect(() => {
    if (!dropdown) return;
    const close = (e: Event) => {
      const t = e.target as Node | null;
      if (t && dropdownElRef.current && dropdownElRef.current.contains(t)) return;
      setDropdown(null);
    };
    const closeResize = () => setDropdown(null);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", closeResize);
    return () => {
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", closeResize);
    };
  }, [dropdown]);

  // 让 document 监听器能读到最新值（监听器用 useCallback 固定身份）
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const columnsRef = useRef(columns);
  columnsRef.current = columns;

  const pad = (r: string[]) => padRow(r, columns.length);

  /** 选中格若越界视为无。 */
  const sel: CellPos | null =
    selected && selected.row < rows.length && selected.col < columns.length
      ? selected
      : null;

  const focusCell = useCallback((r: number, c: number) => {
    const tbl = tableRef.current;
    if (!tbl) return;
    const inp = tbl.querySelector<HTMLInputElement>(
      `td[data-row="${r}"][data-col="${c}"] input`,
    );
    inp?.focus();
    inp?.select();
  }, []);

  // 待聚焦：rows 变更后（如末行 Enter 新增）聚焦目标格
  useEffect(() => {
    const p = pendingFocusRef.current;
    if (!p) return;
    pendingFocusRef.current = null;
    focusCell(p.row, p.col);
  }, [rows, focusCell]);

  const updateCell = (rowIdx: number, colIdx: number, val: string) => {
    onRowsChange(
      rows.map((r, i) =>
        i === rowIdx
          ? pad(r).map((c, j) => (j === colIdx ? val : c))
          : r,
      ),
    );
  };

  const updateColumn = (colIdx: number, val: string) => {
    onColumnsChange(columns.map((c, j) => (j === colIdx ? val : c)));
  };

  const addColumn = () => {
    onColumnsChange([...columns, ""]);
    onRowsChange(rows.map((r) => [...pad(r), ""]));
  };

  const removeColumn = (colIdx: number) => {
    if (columns.length <= 1) return;
    onColumnsChange(columns.filter((_, j) => j !== colIdx));
    onRowsChange(rows.map((r) => pad(r).filter((_, j) => j !== colIdx)));
  };

  const addRow = () => {
    onRowsChange([...rows, new Array(columns.length).fill("")]);
  };

  const removeRow = (rowIdx: number) => {
    onRowsChange(rows.filter((_, i) => i !== rowIdx));
  };

  // ---- 文件拖入：填入目标格 + 其下扩展多行 ----
  const dropFilesAt = (rowIdx: number, colIdx: number, files: FileList) => {
    const paths: string[] = [];
    for (let k = 0; k < files.length; k++) {
      const f = files[k];
      if (!f) continue;
      const p = resolveDroppedPath(f);
      if (p) paths.push(p);
    }
    if (!paths.length) return;
    const cols = columnsRef.current;
    const len = cols.length;
    let newRows = rowsRef.current.map((r) => padRow(r, len));
    while (newRows.length <= rowIdx) {
      newRows.push(new Array(len).fill(""));
    }
    // 第一个文件填入目标格
    newRows[rowIdx] = newRows[rowIdx]!.map((c, j) =>
      j === colIdx ? paths[0]! : c,
    );
    // 其余文件在其下插入新行（同列填路径）
    const extra = paths.slice(1).map((p) => {
      const r = new Array(len).fill("");
      r[colIdx] = p;
      return r;
    });
    newRows = [
      ...newRows.slice(0, rowIdx + 1),
      ...extra,
      ...newRows.slice(rowIdx + 1),
    ];
    onRowsChange(newRows);
    // 选中目标格，方便立即填充柄下拉
    setSelected({ row: rowIdx, col: colIdx });
  };

  const onCellDragOver = (e: DragEvent, r: number, c: number) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    if (!dragOver || dragOver.row !== r || dragOver.col !== c) {
      setDragOver({ row: r, col: c });
    }
  };

  const onCellDragLeave = (r: number, c: number) => {
    if (dragOver && dragOver.row === r && dragOver.col === c) setDragOver(null);
  };

  const onCellDrop = (e: DragEvent, r: number, c: number) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    e.stopPropagation();
    const files = e.dataTransfer.files;
    setDragOver(null);
    if (!files || !files.length) return;
    dropFilesAt(r, c, files);
  };

  // 表格区兜底 drop（未落在具体格上）：追加到末尾、第 0 列
  const onWrapDrop = (e: DragEvent) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    const files = e.dataTransfer.files;
    if (!files || !files.length) return;
    const lastRow = Math.max(0, rowsRef.current.length - 1);
    dropFilesAt(lastRow, 0, files);
  };

  const onWrapDragOver = (e: DragEvent) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
  };

  // ---- 填充柄：拖动 / 双击 ----
  const applyFill = useCallback(
    (drag: FillDrag) => {
      const cols = columnsRef.current;
      const len = cols.length;
      const curRows = rowsRef.current;
      const srcRow = drag.startRow;
      const col = drag.col;
      const srcVal = (curRows[srcRow]?.[col] ?? "").trim();
      if (drag.endRow === drag.startRow) return; // 无填充范围（如双击前的单击）
      const lo = Math.min(drag.startRow, drag.endRow);
      const hi = Math.max(drag.startRow, drag.endRow);
      const newRows = curRows.map((r) => padRow(r, len));
      while (newRows.length <= hi) {
        newRows.push(new Array(len).fill(""));
      }
      for (let r = lo; r <= hi; r++) {
        if (r === srcRow) continue;
        const row = newRows[r]!;
        newRows[r] = row.map((c, j) =>
          j === col ? fillValue(srcVal, r - srcRow) : c,
        );
      }
      onRowsChange(newRows);
    },
    [onRowsChange],
  );

  const onFillMouseMove = useCallback((e: MouseEvent) => {
    const drag = fillDragRef.current;
    if (!drag) return;
    const el = document.elementFromPoint(e.clientX, e.clientY) as Element | null;
    const tr = el?.closest("tr[data-row]") ?? null;
    if (!tr) return;
    const r = Number(tr.getAttribute("data-row"));
    if (Number.isNaN(r)) return;
    if (drag.endRow !== r) {
      drag.endRow = r;
      setFillDrag({ startRow: drag.startRow, col: drag.col, endRow: r });
    }
  }, []);

  const onFillMouseUp = useCallback(() => {
    document.removeEventListener("mousemove", onFillMouseMove);
    document.removeEventListener("mouseup", onFillMouseUp);
    const drag = fillDragRef.current;
    fillDragRef.current = null;
    setFillDrag(null);
    if (drag) applyFill(drag);
  }, [onFillMouseMove, applyFill]);

  const onFillMouseDown = useCallback(
    (e: ReactMouseEvent) => {
      if (!sel) return;
      e.preventDefault(); // 避免输入框失焦 / 文本拖选
      const drag: FillDrag = {
        startRow: sel.row,
        col: sel.col,
        endRow: sel.row,
      };
      fillDragRef.current = drag;
      setFillDrag(drag);
      document.addEventListener("mousemove", onFillMouseMove);
      document.addEventListener("mouseup", onFillMouseUp);
    },
    [sel, onFillMouseMove, onFillMouseUp],
  );

  const onFillDoubleClick = () => {
    if (!sel) return;
    const curRows = rowsRef.current;
    // 最末有数据的行（任意列非空）
    let lastData = -1;
    for (let i = 0; i < curRows.length; i++) {
      if (curRows[i]!.some((v) => v.trim())) lastData = i;
    }
    if (lastData <= sel.row) return;
    applyFill({ startRow: sel.row, col: sel.col, endRow: lastData });
  };

  // 卸载时若残留监听器则清理
  useEffect(() => {
    return () => {
      document.removeEventListener("mousemove", onFillMouseMove);
      document.removeEventListener("mouseup", onFillMouseUp);
    };
  }, [onFillMouseMove, onFillMouseUp]);

  const onCellKeyDown = (
    e: ReactKeyboardEvent<HTMLInputElement>,
    i: number,
    j: number,
  ) => {
    if (e.key === "Escape") {
      if (dropdown) {
        e.preventDefault();
        setDropdown(null);
      }
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      if (i + 1 < rows.length) {
        focusCell(i + 1, j);
      } else {
        addRow();
        pendingFocusRef.current = { row: i + 1, col: j };
      }
    }
  };

  const inFillRange = (r: number, c: number): boolean => {
    if (!fillDrag || fillDrag.col !== c) return false;
    const lo = Math.min(fillDrag.startRow, fillDrag.endRow);
    const hi = Math.max(fillDrag.startRow, fillDrag.endRow);
    return r >= lo && r <= hi;
  };

  // 当前下拉的历史项（按 workflowId + 列 key）；空则不渲染
  const dropdownKey = dropdown ? (columns[dropdown.col] ?? "").trim() : "";
  const dropdownItems = dropdownKey
    ? getHistory(workflowId, dropdownKey)
    : [];
  const pickHistory = (v: string) => {
    if (!dropdown) return;
    updateCell(dropdown.row, dropdown.col, v);
    setDropdown(null);
    focusCell(dropdown.row, dropdown.col);
  };

  return (
    <div
      className="batch-grid-wrap"
      onDrop={onWrapDrop}
      onDragOver={onWrapDragOver}
    >
      <table className="batch-grid" ref={tableRef}>
        <thead>
          <tr>
            <th className="bg-corner" />
            {columns.map((c, j) => (
              <th className="bg-col-head" key={j}>
                <input
                  type="text"
                  placeholder={`参数 ${j + 1}`}
                  value={c}
                  onChange={(e) => updateColumn(j, e.target.value)}
                />
                {columns.length > 1 && (
                  <button
                    type="button"
                    className="bg-col-del"
                    title="删除列"
                    onClick={() => removeColumn(j)}
                  >
                    ×
                  </button>
                )}
              </th>
            ))}
            <th className="bg-col-add">
              <button
                type="button"
                className="bg-add-btn"
                title="新增列"
                onClick={addColumn}
              >
                +
              </button>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} data-row={i}>
              <td className="bg-row-num">
                <span className="bg-row-idx">{i + 1}</span>
                <button
                  type="button"
                  className="bg-row-del"
                  title="删除行"
                  onClick={() => removeRow(i)}
                >
                  ×
                </button>
              </td>
              {columns.map((_, j) => {
                const isSel = sel?.row === i && sel?.col === j;
                const isDragOver = dragOver?.row === i && dragOver?.col === j;
                const isFill = inFillRange(i, j);
                const cls = [
                  "bg-cell",
                  isSel ? "sel" : "",
                  isDragOver ? "drag-over" : "",
                  isFill ? "fill" : "",
                ]
                  .filter(Boolean)
                  .join(" ");
                return (
                  <td
                    key={j}
                    data-row={i}
                    data-col={j}
                    className={cls}
                    onDragOver={(e) => onCellDragOver(e, i, j)}
                    onDragLeave={() => onCellDragLeave(i, j)}
                    onDrop={(e) => onCellDrop(e, i, j)}
                    onMouseDown={() => setSelected({ row: i, col: j })}
                  >
                    <input
                      type="text"
                      placeholder="值"
                      value={pad(r)[j] ?? ""}
                      onFocus={(e) => {
                        setSelected({ row: i, col: j });
                        const key = (columns[j] ?? "").trim();
                        if (key && getHistory(workflowId, key).length) {
                          setDropdown({
                            row: i,
                            col: j,
                            rect: e.currentTarget.getBoundingClientRect(),
                          });
                        } else {
                          setDropdown(null);
                        }
                      }}
                      onBlur={() => setDropdown(null)}
                      onChange={(e) => updateCell(i, j, e.target.value)}
                      onKeyDown={(e) => onCellKeyDown(e, i, j)}
                    />
                    {isSel && (
                      <div
                        className="bg-fill-handle"
                        title="拖动或双击以填充"
                        onMouseDown={onFillMouseDown}
                        onDoubleClick={onFillDoubleClick}
                      />
                    )}
                  </td>
                );
              })}
              <td className="bg-col-add" />
            </tr>
          ))}
          <tr className="bg-row-add-row">
            <td className="bg-row-add">
              <button
                type="button"
                className="bg-add-btn"
                title="新增行"
                onClick={addRow}
              >
                +
              </button>
            </td>
            {columns.map((_, j) => (
              <td key={j} />
            ))}
            <td />
          </tr>
        </tbody>
      </table>
      {dropdown && dropdownItems.length > 0 && (
        <HistoryDropdown
          anchorRect={dropdown.rect}
          filter={pad(rows[dropdown.row] ?? [])[dropdown.col] ?? ""}
          items={dropdownItems}
          onPick={pickHistory}
          rootRef={dropdownElRef}
        />
      )}
    </div>
  );
}
