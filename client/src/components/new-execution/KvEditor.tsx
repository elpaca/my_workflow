/**
 * KvEditor.tsx - 通用 key-value 输入编辑器 + 文件拖拽填路径。
 *
 * 受控组件：rows 由父组件持有状态，便于提交时收集。
 * 拖入文件时通过 preload 暴露的 webUtils.getPathForFile 解析绝对路径，
 * 填入指针所在或第一个空的 value 输入框。
 */
import { useRef, type KeyboardEvent } from "react";
import type { DragEvent } from "react";

export interface KvRow {
  key: string;
  value: string;
}

interface Props {
  rows: KvRow[];
  onChange: (rows: KvRow[]) => void;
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

export function KvEditor({ rows, onChange }: Props) {
  const dragTargetIdx = useRef<number | null>(null);

  const update = (idx: number, patch: Partial<KvRow>) => {
    onChange(rows.map((r, i) => (i === idx ? { ...r, ...patch } : r)));
  };
  const addRow = () => onChange([...rows, { key: "", value: "" }]);
  const removeRow = (idx: number) => onChange(rows.filter((_, i) => i !== idx));

  const onDrop = (e: DragEvent) => {
    // 仅拦截文件拖拽，不影响文本
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    const files = e.dataTransfer.files;
    if (!files || !files.length) return;
    const file = files[0];
    if (!file) return;
    const path = resolveDroppedPath(file);
    if (!path) return;
    // 优先填指针所在行；否则第一个空 value；否则新建行
    let idx = dragTargetIdx.current;
    if (idx === null) {
      idx = rows.findIndex((r) => !r.value.trim());
      if (idx === -1) {
        addRow();
        idx = rows.length;
      }
    }
    if (idx !== null) update(idx, { value: path });
  };

  const onDragOver = (e: DragEvent) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault(); // 允许 drop
  };

  return (
    <div
      onDrop={onDrop}
      onDragOver={onDragOver}
      // 全局阻止文件被当作 URL 打开（drop 时 preventDefault 即可）
    >
      {rows.map((r, i) => (
        <div className="kv-row" key={i}>
          <input
            type="text"
            placeholder="key"
            value={r.key}
            className="kv-key"
            onChange={(e) => update(i, { key: e.target.value })}
            onKeyDown={(e: KeyboardEvent) => {
              if (e.key === "Enter") addRow();
            }}
          />
          <input
            type="text"
            placeholder="value"
            value={r.value}
            className="kv-val"
            onChange={(e) => update(i, { value: e.target.value })}
            onDragEnter={() => (dragTargetIdx.current = i)}
            onDragLeave={() => {
              if (dragTargetIdx.current === i) dragTargetIdx.current = null;
            }}
          />
          <button
            type="button"
            className="kv-del"
            onClick={() => removeRow(i)}
            title="删除"
          >
            ×
          </button>
        </div>
      ))}
      <button
        type="button"
        className="btn secondary sm mt8"
        onClick={addRow}
      >
        + 添加输入
      </button>
    </div>
  );
}
