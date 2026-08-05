/**
 * Sidebar.tsx - 侧栏导航 + 服务端连接状态。
 *
 * 导航用 React Router NavLink，active 状态自动管理。
 * 服务端状态用 React Query 轮询 serverStatus（5s）。
 */
import { NavLink } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/api/client";
import { useUiStore } from "@/store/ui";

const NAV_ITEMS = [
  { to: "/workflows", label: "工作流", route: "workflows" },
  { to: "/executions", label: "执行记录", route: "executions" },
  { to: "/new-execution", label: "新建执行", route: "new-execution" },
  { to: "/batch-execution", label: "批量新建", route: "batch-execution" },
];

function ServerStatus() {
  const qc = useQueryClient();
  const confirm = useUiStore((s) => s.confirm);
  const pushToast = useUiStore((s) => s.pushToast);
  const { data } = useQuery({
    queryKey: ["server-status"],
    queryFn: () => api.serverStatus(),
    refetchInterval: 5000,
    staleTime: 4000,
  });
  const running = data?.running ?? false;

  // 重启服务端：停掉旧进程并重新拉起。改了服务端代码后用它生效，
  // 不必退出整个 app。会中断正在运行的执行，所以先 danger 确认。
  const restartQ = useMutation({
    mutationFn: () => api.restartServer(),
    onSuccess: (res) => {
      if (res.running) pushToast("success", "服务端已重启");
      else pushToast("error", res.error || "服务端重启失败");
      qc.invalidateQueries({ queryKey: ["server-status"] });
    },
    onError: (e) =>
      pushToast("error", e instanceof Error ? e.message : String(e)),
  });

  const onRestart = async () => {
    const ok = await confirm("重启服务端？正在运行的执行会被中断。", true);
    if (!ok) return;
    restartQ.mutate();
  };

  return (
    <div className="server-status">
      <span className={`dot ${running ? "up" : "down"}`} />
      {running ? "服务端已连接" : "服务端未连接"}
      <button
        className="btn secondary sm"
        style={{ display: "block", marginTop: 8, width: "100%" }}
        disabled={restartQ.isPending}
        onClick={onRestart}
      >
        {restartQ.isPending ? "重启中…" : "重启服务端"}
      </button>
    </div>
  );
}

export function Sidebar() {
  return (
    <nav className="sidebar">
      <div className="brand">MyWorkflow</div>
      <ul className="nav">
        {NAV_ITEMS.map((it) => (
          <li key={it.to}>
            <NavLink
              to={it.to}
              className={({ isActive }) => (isActive ? "active" : undefined)}
              data-route={it.route}
            >
              {it.label}
            </NavLink>
          </li>
        ))}
      </ul>
      <ServerStatus />
    </nav>
  );
}
