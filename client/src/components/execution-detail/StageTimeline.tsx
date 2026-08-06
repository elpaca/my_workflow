/**
 * StageTimeline.tsx - 阶段时间线（状态流转可视化）。
 *
 * 任意已开始（有 started_at）的环节均可点击查看其日志：
 * 正在运行的环节 -> 实时流；已结束的环节 -> 历史日志。
 */
import type { ExecutionState } from "@/api/types";
import { StatusBadge } from "@/components/common/StatusBadge";
import { fmtDuration, fmtTime } from "@/lib/format";

interface Props {
  state: ExecutionState;
  /** 当前选中的环节 id（下方日志页展示其内容）；对应时间线条目加粗高亮。 */
  selectedStageId?: string | null;
  onViewStageLog: (stageId: string) => void;
  /** 执行已结束（非 running/pending）：失败/取消的环节可重跑。 */
  resumable?: boolean;
  /** 从指定环节重跑（复用原 work_dir）。 */
  onResume?: (stageId: string) => void;
}

export function StageTimeline({ state, selectedStageId, onViewStageLog, resumable, onResume }: Props) {
  return (
    <div className="timeline">
      {state.stages.map((s) => {
        const clickable = !!s.started_at;
        const canResume =
          !!resumable &&
          !!onResume &&
          (s.status === "failed" || s.status === "cancelled");
        const showBadge =
          s.status !== "completed" &&
          s.status !== "running" &&
          s.status !== "pending" &&
          s.status !== "skipped";
        return (
          <div
            className={`tl-item ${s.status}${clickable ? " clickable" : ""}${s.id === selectedStageId ? " selected" : ""}`}
            key={s.id}
            role={clickable ? "button" : undefined}
            tabIndex={clickable ? 0 : undefined}
            onClick={clickable ? () => onViewStageLog(s.id) : undefined}
            onKeyDown={
              clickable
                ? (e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onViewStageLog(s.id);
                    }
                  }
                : undefined
            }
          >
            <div className="row between">
              <div>
                {s.name ? (
                  <>
                    <span className="tl-name">{s.name}</span>
                    <span
                      className="mono"
                      style={{ color: "var(--fg-dim)" }}
                    >
                      {" \u00b7 "}
                      {s.id}
                    </span>
                  </>
                ) : (
                  <span
                    className="tl-name mono"
                    style={{ color: "var(--accent)" }}
                  >
                    {s.id}
                  </span>
                )}
              </div>
              <div className="row" style={{ gap: 8, alignItems: "center" }}>
                {showBadge && <StatusBadge status={s.status} />}
                {canResume && (
                  <button
                    className="btn sm"
                    onClick={(e) => {
                      e.stopPropagation();
                      onResume!(s.id);
                    }}
                    onKeyDown={(e) => e.stopPropagation()}
                    title={`从 ${s.id} 重新开始（复用原工作目录）`}
                  >
                    重跑
                  </button>
                )}
              </div>
            </div>
            {s.started_at && (
              <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>
                {fmtTime(s.started_at)}
                {s.finished_at
                  ? ` · ${fmtDuration(s.started_at, s.finished_at)}`
                  : " · 进行中"}
              </div>
            )}
            {s.error && (
              <div
                className="muted"
                style={{ fontSize: 12, color: "var(--red)", marginTop: 2 }}
              >
                {s.error}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
