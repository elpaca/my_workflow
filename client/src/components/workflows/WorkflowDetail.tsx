/**
 * WorkflowDetail.tsx - 工作流详情（stages 列表 + 新建执行入口）。
 */
import { useNavigate } from "react-router-dom";
import { useWorkflow } from "@/api/hooks";
import { BackButton } from "@/components/common/BackButton";
import { QueryState } from "@/components/common/QueryState";
import { wfDisplayName } from "@/lib/labels";

export function WorkflowDetail({ wfId }: { wfId: string }) {
  const { data, isLoading, error } = useWorkflow(wfId);
  const navigate = useNavigate();

  return (
    <>
      <QueryState isLoading={isLoading} error={error} data={data}>
        {(wf) => (
          <>
            <div className="row between mb16">
              <div className="row" style={{ gap: 10, minWidth: 0 }}>
                <BackButton to="/workflows" />
                <div style={{ minWidth: 0 }}>
                  <h1 style={{ margin: 0 }}>{wfDisplayName(wf.name, wf.id)}</h1>
                  <div className="muted mono" style={{ fontSize: 12, marginTop: 2 }}>
                    {wf.id}
                  </div>
                </div>
              </div>
              <div className="row" style={{ gap: 8, flexShrink: 0 }}>
                <button
                  type="button"
                  className="wf-new-btn"
                  title="新建执行"
                  onClick={() => navigate(`/new-execution/${wf.id}`)}
                >
                  +
                </button>
              </div>
            </div>
            <div className="card mb16">
              <div className="card-desc">{wf.description || ""}</div>
              {wf.inputs.length > 0 && (
                <div className="mt8" style={{ fontSize: 13 }}>
                  <span className="muted">默认输入：</span>
                  {wf.inputs.map((i) => (
                    <span
                      key={i.key}
                      className="mono"
                      style={{ marginRight: 8 }}
                      title={i.description || undefined}
                    >
                      {i.key}
                    </span>
                  ))}
                </div>
              )}
            </div>
            <h2>环节 ({wf.stages.length})</h2>
            <div className="card">
              <ul className="stage-list">
                {wf.stages.map((s, i) => (
                  <li key={s.id} className="stage-item">
                    <span className="stage-idx">{i + 1}</span>
                    <span className="stage-name">{s.name || s.id}</span>
                    {s.name && <span className="stage-id">{s.id}</span>}
                    <span className={`stage-type ${s.type}`}>{s.type}</span>
                    {s.concurrency != null && (
                      <span
                        className="stage-concurrency"
                        title={`同一工作流并行执行时，本环节最多 ${s.concurrency} 个同时运行`}
                      >
                        ≤{s.concurrency}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          </>
        )}
      </QueryState>
    </>
  );
}
