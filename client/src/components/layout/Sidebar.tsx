/**
 * Sidebar.tsx - 侧栏导航。
 *
 * 导航用 React Router NavLink，active 状态自动管理。
 *
 * 服务器连接状态不再常驻指示器：连接异常由 ServerConnectionMonitor
 * 弹 toast 提示，重启服务器入口移至 macOS 菜单栏（见 main.js）。
 */
import { NavLink } from "react-router-dom";

const NAV_ITEMS = [
  { to: "/workflows", label: "工作流", route: "workflows" },
  { to: "/new-execution", label: "新建执行", route: "new-execution" },
  { to: "/executions", label: "执行记录", route: "executions" },
  { to: "/bili", label: "Bilibili", route: "bili" },
];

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
    </nav>
  );
}
