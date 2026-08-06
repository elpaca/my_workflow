/**
 * Sidebar.tsx - 侧栏导航。
 *
 * 两个顶级板块（各一条独立路由历史链）：
 *   - 工作流（可展开二级：工作流列表 / 新建执行 / 执行记录）
 *   - Bilibili
 * 另有底部「设置」入口（独立板块，不可展开）。
 *
 * 点击行为：
 *   - 一级菜单（板块名）= restore：切到该板块并回到其"记忆位置"（当前游标页）。
 *     已在当前板块则 no-op。不是固定跳首页。
 *   - 二级菜单（入口页）= resetTo：把该板块链重置为 [page]（清空回退历史），跳到该页。
 *
 * 高亮：二级项命中当前路径时高亮该项；否则（如在详情页 /workflow/:id）高亮一级板块名，
 * 避免双重高亮。
 *
 * 保留 <a> 元素（href 指向目标路由）以复用既有 .nav li a 样式，点击 preventDefault 后走
 * useNav()（href 仅供中键打开等回退，实际跳转目标由 nav 动作决定）。
 *
 * 服务器连接状态不再常驻指示器：连接异常由 ServerConnectionMonitor 弹 toast 提示，
 * 重启服务器入口移至 macOS 菜单栏（见 main.js）。
 */
import { useState } from "react";
import { useLocation } from "react-router-dom";
import { useNav } from "@/lib/nav";

export function Sidebar() {
  const nav = useNav();
  const path = useLocation().pathname;
  // 「工作流」二级默认展开。
  const [wfExpanded, setWfExpanded] = useState(true);

  const seg = path.replace(/^\/+/, "").split("/")[0] ?? "";
  const inWorkflows = [
    "workflow",
    "workflows",
    "new-execution",
    "execution",
    "executions",
  ].includes(seg);

  // 二级入口页命中判断
  const isWfList = path === "/workflows";
  const isNewExec = path.startsWith("/new-execution");
  const isExecutions = path.startsWith("/execution"); // /executions、/execution/:id
  const isBili = path.startsWith("/bili");
  const isSettings = path.startsWith("/settings");
  // 一级「工作流」高亮：在工作流板块内且未命中任何二级入口（即 /workflow/:id 详情页）
  const isWorkflowsTop = inWorkflows && !isWfList && !isNewExec && !isExecutions;

  return (
    <nav className="sidebar">
      <div className="brand">MyWorkflow</div>
      <ul className="nav">
        <li className="nav-group">
          <div className="nav-group-row">
            <a
              href="#/workflows"
              className={isWorkflowsTop ? "active" : undefined}
              aria-current={isWorkflowsTop ? "page" : undefined}
              title="回到工作流板块的记忆位置"
              onClick={(e) => {
                e.preventDefault();
                nav.restore("workflows");
              }}
            >
              工作流
            </a>
            <button
              type="button"
              className="nav-toggle"
              title={wfExpanded ? "收起" : "展开"}
              aria-expanded={wfExpanded}
              aria-label={wfExpanded ? "收起工作流子项" : "展开工作流子项"}
              onClick={() => setWfExpanded((v) => !v)}
            >
              {wfExpanded ? "▾" : "▸"}
            </button>
          </div>
          {wfExpanded && (
            <ul className="nav-sub">
              <li>
                <a
                  href="#/workflows"
                  className={isWfList ? "active" : undefined}
                  onClick={(e) => {
                    e.preventDefault();
                    nav.resetTo("/workflows");
                  }}
                >
                  工作流列表
                </a>
              </li>
              <li>
                <a
                  href="#/new-execution"
                  className={isNewExec ? "active" : undefined}
                  onClick={(e) => {
                    e.preventDefault();
                    nav.resetTo("/new-execution");
                  }}
                >
                  新建执行
                </a>
              </li>
              <li>
                <a
                  href="#/executions"
                  className={isExecutions ? "active" : undefined}
                  onClick={(e) => {
                    e.preventDefault();
                    nav.resetTo("/executions");
                  }}
                >
                  执行记录
                </a>
              </li>
            </ul>
          )}
        </li>
        <li>
          <a
            href="#/bili"
            className={isBili ? "active" : undefined}
            aria-current={isBili ? "page" : undefined}
            title="回到 Bilibili 板块的记忆位置"
            onClick={(e) => {
              e.preventDefault();
              nav.restore("bili");
            }}
          >
            Bilibili
          </a>
        </li>
      </ul>
      <div className="nav-bottom">
        <a
          href="#/settings"
          className={isSettings ? "active" : undefined}
          aria-current={isSettings ? "page" : undefined}
          title="设置"
          onClick={(e) => {
            e.preventDefault();
            nav.restore("settings");
          }}
        >
          ⚙ 设置
        </a>
      </div>
    </nav>
  );
}
