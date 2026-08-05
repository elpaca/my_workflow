/**
 * StagePicker.tsx - 环节范围勾选（连续子序列校验）。
 *
 * 勾选需为工作流 stages 的连续子序列，否则高亮为红色（提交时服务端会 422）。
 */
import { useMemo } from "react";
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

  const toggle = (id: string) => {
    if (selected.includes(id)) {
      onChange(selected.filter((s) => s !== id));
    } else {
      onChange([...selected, id]);
    }
  };

  return (
    <div className="card">
      {stages.map((s) => (
        <div className="checkbox-row" key={s.id}>
          <input
            type="checkbox"
            id={`stage_${s.id}`}
            value={s.id}
            checked={selected.includes(s.id)}
            onChange={() => toggle(s.id)}
            style={{ accentColor: contiguous ? "var(--green)" : "var(--red)" }}
          />
          <label htmlFor={`stage_${s.id}`} style={{ cursor: "pointer", flex: 1 }}>
            <span>{s.name || s.id}</span>
            {s.name && (
              <span className="mono muted">{" \u00b7 "}{s.id}</span>
            )}
            <span className="muted"> ({s.type})</span>
          </label>
        </div>
      ))}
      <div className="muted mt8" style={{ fontSize: 12 }}>
        勾选的环节需为工作流中的连续子序列，否则提交时将报错。
      </div>
    </div>
  );
}
