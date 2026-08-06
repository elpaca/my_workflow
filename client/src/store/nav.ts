/**
 * nav.ts - 路由历史链（nav chain）状态。
 *
 * 语义：侧栏每个顶级板块 = 一条独立的路由历史链（stack + cursor）。三个板块三条链，
 * 互不影响。
 *   - 板块内跳转（卡片、"+" 等）= push：当前链截断前向历史并追加。
 *   - 跨板块跳转（如 bili 里点开某个执行）= push 到目标板块链：**保留**目标链已有历史
 *     并追加（不擦除目标链的"原状态"），来源板块链原样保留。
 *   - 侧栏一级菜单（板块名）= restore：切到该板块并回到其"记忆位置"（当前游标页）；
 *     已在当前板块则 no-op（不固定跳首页）。
 *   - 侧栏二级菜单（入口页）= resetTo：把该板块链重置为 [path]（清空回退历史），跳到该页。
 *   - 返回按钮 = back：当前链游标回退一格。
 *
 * 浏览器只有单一 history 栈，没有"多链"概念；故此处自维护每条链的簿记，实际跳转仍走
 * react-router 的 useNavigate（lib/nav.ts）。
 *
 * section 划分（按路径首段）--只有三条独立链：
 *   - workflows  /workflows / /workflow/:id / /new-execution(/:id) / /executions / /execution/:id
 *   - bili       /bili / /bili/user/:uid
 *   - settings   /settings
 */
import { create } from "zustand";

export type Section = "workflows" | "bili" | "settings";

/** 各 section 的根路径（= 侧栏一级菜单首次进入时的落点）。 */
export const SECTION_ROOT: Record<Section, string> = {
  workflows: "/workflows",
  bili: "/bili",
  settings: "/settings",
};

/** 由路径推断所属 section。未知首段归 workflows（兜底）。 */
export function sectionOf(path: string): Section {
  const seg = path.replace(/^\/+/, "").split("/")[0] ?? "";
  switch (seg) {
    case "workflow":
    case "workflows":
    case "new-execution":
    case "execution":
    case "executions":
      return "workflows";
    case "bili":
      return "bili";
    case "settings":
      return "settings";
    default:
      return "workflows";
  }
}

/**
 * 路径的"隐含父级"--用于直接打开 URL / 浏览器后退到未知路径时重建链（让返回按钮可用）。
 * - section 根（/workflows、/bili）：无父级（null）
 * - /workflow/:id、/new-execution(/:id)、/executions：父级 = /workflows
 * - /execution/:id：父级 = /executions
 * - /bili/user/:uid：父级 = /bili
 */
function parentOf(path: string): string | null {
  const sec = sectionOf(path);
  if (path === SECTION_ROOT[sec]) return null;
  const seg = path.replace(/^\/+/, "").split("/")[0] ?? "";
  switch (seg) {
    case "workflow":
    case "new-execution":
    case "executions":
      return "/workflows";
    case "execution":
      return "/executions";
    case "bili":
      return "/bili";
    default:
      return SECTION_ROOT[sec];
  }
}

/** 单条历史链：栈 + 游标。不变式：stack 非空时 0 <= cursor < stack.length。 */
interface Chain {
  stack: string[];
  cursor: number;
}

/** 跳转意图：由 useNav 交给 react-router 执行。replace=true 时不留浏览器历史条目。 */
export interface NavIntent {
  path: string;
  replace: boolean;
}

interface NavState {
  chains: Partial<Record<Section, Chain>>;
  active: Section;
  /** 板块内/跨板块跳转（卡片、"+" 等）：在目标链上追加（保留目标链历史）。 */
  push: (path: string) => NavIntent | null;
  /** 返回：当前链游标回退一格。无上级返回 null。 */
  back: () => NavIntent | null;
  /** 侧栏一级菜单：切到该板块并回到其游标页；已在当前板块返回 null（no-op）。 */
  restore: (section: Section) => NavIntent | null;
  /** 侧栏二级菜单：把目标板块链重置为 [path]（清空回退历史），跳到 path。 */
  resetTo: (path: string) => NavIntent;
  /** 浏览器 back/forward（外部导航）后的对账：已知路径恢复游标，未知路径按隐含父级重建。 */
  reconcile: (path: string) => void;
}

/** 为某 section 创建首条链：详情->[parent, path]（返回按钮可用）；根->[path]。 */
function freshChain(path: string): Chain {
  const parent = parentOf(path);
  return parent ? { stack: [parent, path], cursor: 1 } : { stack: [path], cursor: 0 };
}

export const useNavStore = create<NavState>((set, get) => ({
  chains: {},
  active: "workflows", // 占位；挂载时由 <NavSync/> reconcile 校正

  push: (path) => {
    const s = get();
    const sec = sectionOf(path);
    const cur = s.chains[sec];

    // 目标链当前游标页就是 path：不重复入栈
    if (cur && cur.stack[cur.cursor] === path) {
      if (sec === s.active) return null; // 同板块同页：no-op
      set({ active: sec }); // 跨板块：仅切板块，回到该页
      return { path, replace: true };
    }

    if (!cur) {
      // 该板块从未访问：建首条链（带隐含父级，返回按钮可用）
      set({ chains: { ...s.chains, [sec]: freshChain(path) }, active: sec });
      return { path, replace: false };
    }

    // 已有链：保留历史，截断游标之后的前向历史并追加
    const stack = cur.stack.slice(0, cur.cursor + 1);
    stack.push(path);
    set({
      chains: { ...s.chains, [sec]: { stack, cursor: stack.length - 1 } },
      active: sec,
    });
    return { path, replace: false };
  },

  back: () => {
    const s = get();
    const cur = s.chains[s.active];
    if (!cur || cur.cursor <= 0) return null;
    const cursor = cur.cursor - 1;
    const path = cur.stack[cursor];
    if (!path) return null;
    set({ chains: { ...s.chains, [s.active]: { stack: cur.stack, cursor } } });
    return { path, replace: true };
  },

  restore: (section) => {
    const s = get();
    if (section === s.active) return null; // 已在当前板块：原地在记忆位置，no-op
    const cur = s.chains[section];
    if (!cur) {
      // 从未访问：进到该板块根
      const path = SECTION_ROOT[section];
      set({
        chains: { ...s.chains, [section]: { stack: [path], cursor: 0 } },
        active: section,
      });
      return { path, replace: true };
    }
    // 回到该链当前游标页；链本身不变
    const path = cur.stack[cur.cursor];
    if (!path) return null;
    set({ active: section });
    return { path, replace: true };
  },

  resetTo: (path) => {
    const s = get();
    const sec = sectionOf(path);
    // 重置该板块链为 [path]（清空回退历史），跳到 path
    set({
      chains: { ...s.chains, [sec]: { stack: [path], cursor: 0 } },
      active: sec,
    });
    return { path, replace: true };
  },

  reconcile: (path) => {
    const s = get();
    const sec = sectionOf(path);
    const cur = s.chains[sec];
    const idx = cur?.stack.indexOf(path) ?? -1;
    const next: Chain =
      idx >= 0 ? { stack: cur!.stack, cursor: idx } : freshChain(path);
    // 仅在实际有变化时写（避免多余 re-render）
    const changed =
      s.active !== sec ||
      !cur ||
      cur.cursor !== next.cursor ||
      cur.stack !== next.stack;
    if (changed) set({ active: sec, chains: { ...s.chains, [sec]: next } });
  },
}));
