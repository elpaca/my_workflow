/**
 * nav.ts - 路由历史链的 React 绑定。
 *
 * 把 store/nav.ts 的纯状态动作接到 react-router 的 useNavigate 上，对外暴露：
 *   - useNav()    : push / back / restore / resetTo（替代裸 useNavigate）
 *   - useCanBack(): 当前链是否有上级（返回按钮显隐依据）
 *   - <NavSync/>  : 放在 Router 内，监听 location 变化对账浏览器 back/forward
 *
 * 动作语义见 store/nav.ts 头注释。简言之：
 *   - push    : 板块内/跨板块下钻（卡片、"+" 等），目标链追加。
 *   - back    : 返回按钮，当前链游标回退。
 *   - restore : 侧栏一级菜单，切板块并回到其记忆位置。
 *   - resetTo : 侧栏二级菜单，重置该板块链为 [page]。
 *
 * 我们自己发起的跳转设 pendingInternal 标志，<NavSync/> 见到则跳过对账（避免覆盖
 * 刚算好的链状态）；只有浏览器主动 back/forward（及首启直接打开某页）才对账。
 */
import { useEffect, useMemo } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useNavStore, type NavIntent, type Section } from "@/store/nav";

/** 标志：最近一次跳转是否由 useNav 发起（内部）。模块级，useNav 与 NavSync 共享。 */
let pendingInternal = false;

/** 执行 store 动作返回的意图（null=no-op）：设标志 + 真实跳转。 */
function run(
  navigate: (path: string, opts: { replace: boolean }) => void,
  intent: NavIntent | null,
) {
  if (!intent) return;
  pendingInternal = true;
  navigate(intent.path, { replace: intent.replace });
}

export interface Nav {
  push: (path: string) => void;
  back: () => void;
  restore: (section: Section) => void;
  resetTo: (path: string) => void;
}

export function useNav(): Nav {
  const navigate = useNavigate();
  const push = useNavStore((s) => s.push);
  const back = useNavStore((s) => s.back);
  const restore = useNavStore((s) => s.restore);
  const resetTo = useNavStore((s) => s.resetTo);
  return useMemo<Nav>(
    () => ({
      push: (p) => run(navigate, push(p)),
      back: () => run(navigate, back()),
      restore: (sec) => run(navigate, restore(sec)),
      resetTo: (p) => run(navigate, resetTo(p)),
    }),
    [navigate, push, back, restore, resetTo],
  );
}

/** 当前链是否还有上级（返回按钮显隐）。 */
export function useCanBack(): boolean {
  return useNavStore((s) => {
    const ch = s.chains[s.active];
    return !!ch && ch.cursor > 0;
  });
}

/**
 * 放在 <HashRouter> 内（App 顶层）。监听 location 变化：
 * 内部跳转（pendingInternal）仅清标志；外部跳转（浏览器 back/forward、首启）对账。
 */
export function NavSync() {
  const location = useLocation();
  const reconcile = useNavStore((s) => s.reconcile);
  const nav = useNav();
  useEffect(() => {
    if (pendingInternal) {
      pendingInternal = false;
      return;
    }
    reconcile(location.pathname);
  }, [location.pathname, reconcile]);

  // macOS 菜单栏「设置…」(Cmd+,)：切到设置板块（等同点击侧栏设置项）。
  useEffect(() => {
    return window.api.on("menu:openSettings", () => {
      nav.restore("settings");
    });
  }, [nav]);
  return null;
}
