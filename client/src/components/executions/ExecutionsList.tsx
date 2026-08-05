/**
 * ExecutionsList.tsx - 执行记录列表（带工作流/状态筛选）。
 *
 * 筛选条件存 Zustand，切换时 React Query 自动按 key 重新请求。
 */
import { useNavigate } from "react-router-dom";
import { useExecutions, useWorkflows } from "@/api/hooks";
import { QueryState } from "@/components/common/QueryState";
import { StatusBadge } from "@/components/common/StatusBadge";
import { fmtTime } from "@/lib/format";
import { STATUS_LABELS, wfDisplayName } from "@/lib/labels";
import { useUiStore } from "@/store/ui";

export function ExecutionsList() {
  const filter = useUiStore((s) => s.execFilter);
  const setFilter = useUiStore((s) => s.setExecFilter);
  const navigate = useNavigate();

  const execParams: { workflow_id?: string; status?: string } = {};
  if (filter.workflow_id) execParams.workflow_id = filter.workflow_id;
  if (filter.status) execParams.status = filter.status;
  const execQ = useExecutions(execParams);
  const wfQ = useWorkflows();

  return (
    <>
      <h1>执行记录</h1>
      <div className="row mb16" style={{ gap: 12 }}>
        <select
          value={filter.workflow_id}
          onChange={(e) => setFilter({ workflow_id: e.target.value })}
          style={{ width: "auto" }}
        >
          <option value="">全部工作流</option>
          {wfQ.data?.workflows.map((w) => (
            <option key={w.id} value={w.id}>
              {wfDisplayName(w.name, w.id)} · {w.id}
            </option>
          ))}
        </select>
        <select
          value={filter.status}
          onChange={(e) => setFilter({ status: e.target.value })}
          style={{ width: "auto" }}
        >
          <option value="">全部状态</option>
          {Object.entries(STATUS_LABELS).map(([s, label]) => (
            <option key={s} value={s}>
              {label}
            </option>
          ))}
        </select>
      </div>

      <QueryState
        isLoading={execQ.isLoading}
        error={execQ.error}
        data={execQ.data}
        empty={execQ.data?.executions.length === 0}
        emptyText="暂无执行记录"
      >
        {({ executions }) => (
          <div className="card" style={{ padding: 0 }}>
            <table>
              <thead>
                <tr>
                  <th>显示名</th>
                  <th>工作流</th>
                  <th>状态</th>
                  <th>创建时间</th>
                </tr>
              </thead>
              <tbody>
                {executions.map((e) => (
                  <tr
                    key={e.id}
                    className="clickable"
                    onClick={() => navigate(`/execution/${e.id}`)}
                  >
                    <td
                      style={{
                        maxWidth: 360,
                        overflow: "hidden",
                      }}
                    >
                      {/* 显示名优先 title（工作流配置的 execution_title 模板渲染结果），
                          无则回退执行 id；有 title 时另起一行小字显示 id 供定位。 */}
                      <div
                        style={{
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {e.title || e.id}
                      </div>
                      {e.title && (
                        <div
                          className="muted mono"
                          style={{ fontSize: 11 }}
                        >
                          {e.id}
                        </div>
                      )}
                    </td>
                    <td>
                      <div>{wfDisplayName(e.workflow_name, e.workflow_id)}</div>
                      <div className="muted mono" style={{ fontSize: 11 }}>
                        {e.workflow_id}
                      </div>
                    </td>
                    <td>
                      <StatusBadge status={e.status} />
                    </td>
                    <td className="muted">{fmtTime(e.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </QueryState>
    </>
  );
}
