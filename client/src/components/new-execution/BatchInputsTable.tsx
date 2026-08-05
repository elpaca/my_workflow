/**
 * BatchInputsTable.tsx - 批量执行输入参数表格编辑器。
 *
 * 列 = 输入参数 key（可增删），行 = 一次执行。
 * 支持拖入多个文件：在指针所在列追加多行（一文件一行），路径填入该列--
 * 适合「一批字幕文件 -> 一批执行」的场景。
 *
 * 受控组件：columns / rows 由父组件持有，便于提交时收集。
 */
import { useRef, type DragEvent } from "react";

interface Props {
  columns: string[];
  rows: string[][];
  onColumnsChange: (columns: string[]) => void;
  onRowsChange: (rows: string[][]) => void;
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

export function BatchInputsTable({
  columns,
  rows,
  onColumnsChange,
  onRowsChange,
}: Props) {
  const dragColRef = useRef<number | null>(null);

  /** 把行补齐 / 截断到 columns 长度（渲染与编辑时用，不修改原数组）。 */
  const pad = (r: string[]): string[] => {
    const copy = [...r];
    while (copy.length < columns.length) copy.push("");
    return copy.slice(0, columns.length);
  };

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

  // 拖入多个文件 -> 在指针所在列追加多行（一文件一行），路径填入该列。
  const onDrop = (e: DragEvent) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    const files = e.dataTransfer.files;
    if (!files || !files.length) return;
    const paths: string[] = [];
    for (let k = 0; k < files.length; k++) {
      const f = files[k];
      if (!f) continue;
      const p = resolveDroppedPath(f);
      if (p) paths.push(p);
    }
    if (!paths.length) return;
    const colIdx = dragColRef.current ?? 0;
    const targetCol = Math.max(0, Math.min(colIdx, columns.length - 1));
    const newRows = [...rows];
    for (const p of paths) {
      const r = new Array(columns.length).fill("");
      r[targetCol] = p;
      newRows.push(r);
    }
    onRowsChange(newRows);
    dragColRef.current = null;
  };

  const onDragOver = (e: DragEvent) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault(); // 允许 drop
  };

  return (
    <div className="batch-table-wrap" onDrop={onDrop} onDragOver={onDragOver}>
      <table className="batch-table">
        <thead>
          <tr>
            {columns.map((c, j) => (
              <th key={j} onDragEnter={() => (dragColRef.current = j)}>
                <div className="batch-col-head">
                  <input
                    type="text"
                    placeholder="参数名"
                    value={c}
                    onChange={(e) => updateColumn(j, e.target.value)}
                  />
                  {columns.length > 1 && (
                    <button
                      type="button"
                      className="kv-del"
                      title="删除列"
                      onClick={() => removeColumn(j)}
                    >
                      ×
                    </button>
                  )}
                </div>
              </th>
            ))}
            <th className="batch-col-add">
              <button
                type="button"
                className="btn secondary sm"
                onClick={addColumn}
              >
                + 列
              </button>
            </th>
            <th className="batch-row-del-head" />
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              {columns.map((_, j) => (
                <td key={j} onDragEnter={() => (dragColRef.current = j)}>
                  <input
                    type="text"
                    placeholder="值"
                    value={pad(r)[j] ?? ""}
                    onChange={(e) => updateCell(i, j, e.target.value)}
                  />
                </td>
              ))}
              <td className="batch-col-add" />
              <td className="batch-row-del">
                <button
                  type="button"
                  className="kv-del"
                  title="删除行"
                  onClick={() => removeRow(i)}
                >
                  ×
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <button type="button" className="btn secondary sm mt8" onClick={addRow}>
        + 添加行
      </button>
    </div>
  );
}
