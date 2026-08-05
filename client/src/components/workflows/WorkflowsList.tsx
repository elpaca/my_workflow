/**
 * WorkflowsList.tsx - 工作流列表（卡片）。
 */
import { useNavigate } from "react-router-dom";
import { useWorkflows } from "@/api/hooks";
import { QueryState } from "@/components/common/QueryState";
import { wfDisplayName } from "@/lib/labels";

export function WorkflowsList() {
  const { data, isLoading, error } = useWorkflows();
  const navigate = useNavigate();

  return (
    <>
      <h1>工作流</h1>
      <QueryState
        isLoading={isLoading}
        error={error}
        data={data}
        empty={data?.workflows.length === 0}
        emptyText="暂无工作流。请将工作流文件夹放入 ~/.my_workflow/workflows/"
      >
        {({ workflows }) => (
          <>
            {workflows.map((w) => (
              <div
                key={w.id}
                className="card clickable"
                onClick={() => navigate(`/workflow/${w.id}`)}
              >
                <div className="row between">
                  <div>
                    <div className="card-title">{wfDisplayName(w.name, w.id)}</div>
                    <div className="muted mono" style={{ fontSize: 12 }}>
                      {w.id}
                    </div>
                  </div>
                  <div className="row" style={{ gap: 8, alignItems: "center" }}>
                    <span className="badge">{w.stage_count} 环节</span>
                    <button
                      type="button"
                      className="wf-new-btn"
                      title="新建执行"
                      onClick={(e) => {
                        e.stopPropagation();
                        navigate(`/new-execution/${w.id}`);
                      }}
                    >
                      +
                    </button>
                  </div>
                </div>
                <div className="card-desc">{w.description || ""}</div>
                <div className="mt8 muted mono">{w.stage_ids.join(" -> ")}</div>
              </div>
            ))}
          </>
        )}
      </QueryState>
    </>
  );
}
