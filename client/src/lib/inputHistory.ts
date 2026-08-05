/**
 * inputHistory.ts - 批量执行输入参数的历史记录（localStorage 持久化）。
 *
 * 以 (workflow_id, input_key) 为单位记录用户提交过的参数值，供下次填充时
 * 在单元格下拉中快速选用。仅客户端使用，不与服务端交互。
 *
 * 存储结构（嵌套，避免分隔符冲突）：
 *   { [workflowId]: { [inputKey]: string[] } }   // 最近优先、去重、限长
 *
 * localStorage key: `my_workflow:input_history`。所有读写均防御式：解析失败
 * 或环境无 localStorage（如沙箱）时静默退化为空，绝不抛错影响主流程。
 */

const STORAGE_KEY = "my_workflow:input_history";
/** 每个参数 key 最多保留多少条历史。 */
const MAX_PER_KEY = 50;

type HistoryStore = Record<string, Record<string, string[]>>;

function isStorageAvailable(): boolean {
  try {
    return typeof window !== "undefined" && !!window.localStorage;
  } catch {
    return false;
  }
}

/** 读取整个历史存储；失败返回空对象。 */
function loadStore(): HistoryStore {
  if (!isStorageAvailable()) return {};
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object") return parsed as HistoryStore;
    return {};
  } catch {
    return {};
  }
}

/** 写回整个历史存储；失败静默。 */
function saveStore(store: HistoryStore): void {
  if (!isStorageAvailable()) return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
  } catch {
    /* 配额不足等：静默放弃，不影响主流程 */
  }
}

/**
 * 取某参数的历史值列表（最近优先）。workflowId / key 为空时返回空。
 */
export function getHistory(workflowId: string, key: string): string[] {
  if (!workflowId || !key) return [];
  const store = loadStore();
  return store[workflowId]?.[key] ?? [];
}

/**
 * 追加一条历史：去重后置顶，超出上限截断。空值不记录。
 */
export function addHistory(workflowId: string, key: string, value: string): void {
  const v = value?.trim();
  if (!workflowId || !key || !v) return;
  const store = loadStore();
  const wfMap = store[workflowId] ?? {};
  const list = wfMap[key] ?? [];
  const filtered = list.filter((x) => x !== v);
  filtered.unshift(v);
  wfMap[key] = filtered.slice(0, MAX_PER_KEY);
  store[workflowId] = wfMap;
  saveStore(store);
}

/**
 * 批量追加：一次执行的多组参数。entries 为 {key, value} 列表。
 * 用于提交成功后一次性记录一行/多行参数。
 */
export function addHistoryBatch(
  workflowId: string,
  entries: { key: string; value: string }[],
): void {
  if (!workflowId) return;
  const store = loadStore();
  const wfMap = store[workflowId] ?? {};
  for (const { key, value } of entries) {
    const v = value?.trim();
    if (!key || !v) continue;
    const list = wfMap[key] ?? [];
    const filtered = list.filter((x) => x !== v);
    filtered.unshift(v);
    wfMap[key] = filtered.slice(0, MAX_PER_KEY);
  }
  store[workflowId] = wfMap;
  saveStore(store);
}

/**
 * 清除某 workflow 下指定 key 的历史（或整个 workflow 的全部历史，当 key 省略）。
 * 供「管理历史」类操作使用。
 */
export function clearHistory(workflowId: string, key?: string): void {
  if (!workflowId) return;
  const store = loadStore();
  if (!store[workflowId]) return;
  if (key === undefined) {
    delete store[workflowId];
  } else {
    delete store[workflowId][key];
  }
  saveStore(store);
}
