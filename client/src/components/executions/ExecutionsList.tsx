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
                  <th>ID</th>
                  <th>工作流</th>
                  <th>状态</th>
                  <th>标题</th>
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
                      className="mono"
                      style={{
                        maxWidth: 300,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                      }}
                    >
                      {e.id}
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
                    <td>{e.title || ""}</td>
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
