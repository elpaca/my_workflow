/**
 * App.tsx - 应用布局 + 路由表。
 *
 * 布局：侧栏 + 内容区。全局 Toast / ConfirmDialog / 服务器连接监测挂在顶层。
 * 路由用 React Router，参数化的 workflow/execution id 经 useParams 取。
 */
import { useRef } from "react";
import { Navigate, Route, Routes, useParams } from "react-router-dom";
import { NavSync } from "@/lib/nav";
import { useScrollRestoration } from "@/lib/useScrollRestoration";
import { Sidebar } from "@/components/layout/Sidebar";
import { ServerConnectionMonitor } from "@/components/layout/ServerConnectionMonitor";
import { Toasts } from "@/components/layout/Toasts";
import { ConfirmDialog } from "@/components/layout/ConfirmDialog";
import { WorkflowsList } from "@/components/workflows/WorkflowsList";
import { WorkflowDetail } from "@/components/workflows/WorkflowDetail";
import { ExecutionsList } from "@/components/executions/ExecutionsList";
import { BatchExecution } from "@/components/new-execution/BatchExecution";
import { ExecutionDetail } from "@/components/execution-detail/ExecutionDetail";
import { BiliHome } from "@/components/bilibili/BiliHome";
import { UserVideos } from "@/components/bilibili/UserVideos";
import { SettingsPage } from "@/components/settings/SettingsPage";

function WorkflowDetailRoute() {
  const { id } = useParams();
  if (!id) return <Navigate to="/workflows" replace />;
  return <WorkflowDetail wfId={id} />;
}

function NewExecutionRoute() {
  const { id } = useParams();
  return <BatchExecution preselectWf={id ?? null} />;
}

function ExecutionDetailRoute() {
  const { id } = useParams();
  if (!id) return <Navigate to="/executions" replace />;
  // key=id：切换到不同执行时整体重挂，重置 stageLog / tab / userPicked 等本地
  // 状态，避免上一个执行选中的环节 id 残留到新执行（可能不存在 -> 空日志）。
  return <ExecutionDetail key={id} execId={id} />;
}

export default function App() {
  const contentRef = useRef<HTMLElement>(null);
  useScrollRestoration(contentRef);
  return (
    <div className="app-shell">
      <div className="drag-region" aria-hidden="true" />
      <NavSync />
      <Sidebar />
      <main className="content" ref={contentRef}>
        <Routes>
          <Route path="/" element={<Navigate to="/workflows" replace />} />
          <Route path="/workflows" element={<WorkflowsList />} />
          <Route path="/workflow/:id" element={<WorkflowDetailRoute />} />
          <Route path="/new-execution" element={<NewExecutionRoute />} />
          <Route path="/new-execution/:id" element={<NewExecutionRoute />} />
          <Route path="/executions" element={<ExecutionsList />} />
          <Route path="/execution/:id" element={<ExecutionDetailRoute />} />
          <Route path="/bili" element={<BiliHome />} />
          <Route path="/bili/user/:uid" element={<UserVideos />} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="*" element={<Navigate to="/workflows" replace />} />
        </Routes>
      </main>
      <Toasts />
      <ConfirmDialog />
      <ServerConnectionMonitor />
    </div>
  );
}
