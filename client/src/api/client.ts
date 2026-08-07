/**
 * client.ts - 经主进程代理的 HTTP 客户端封装。
 *
 * 渲染层不直接发 HTTP（规避 CORS / mixed-content / EventSource 限制），
 * 统一走 window.api.request（preload 桥接 -> main.js 代理）。
 *
 * 此模块提供：
 *   - request(): 原始响应（含 status）
 *   - getJSON / postJSON / deleteJSON / postVoid: 抛错的便捷方法
 *   - 高层资源方法：workflows / executions / logs / files
 *
 * 错误模型：HTTP >= 400 抛 ApiError（含 status + 服务器 message）；
 *          连接失败（status 0）抛 ApiError("无法连接服务器")。
 */

import type {
  CreateExecutionBody,
  ExecutionLogs,
  ExecutionState,
  FileContentResponse,
  FilesListResponse,
  LogsResponse,
  RestartResult,
  UpdateWorkflowBody,
  WorkflowDetail,
  WorkflowSummary,
} from "./types";

/** API 层错误，携带 HTTP 状态码与服务器消息。 */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly detail?: unknown,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

type ProxyResponse = { status: number; data: unknown; error?: string };

async function request(
  method: string,
  urlPath: string,
  body?: unknown,
): Promise<ProxyResponse> {
  return window.api.request(method, urlPath, body ?? null);
}

/** 发起 JSON 请求，返回解析后的 data；HTTP >= 400 抛 ApiError。 */
async function send<T>(
  method: string,
  urlPath: string,
  body?: unknown,
): Promise<T> {
  const res = await request(method, urlPath, body);
  if (res.status === 0) {
    throw new ApiError("无法连接服务器", 0);
  }
  if (res.status >= 400) {
    const data = res.data as Record<string, unknown> | undefined;
    const msg =
      (data && (data.message as string)) ||
      (data && (data.error as string)) ||
      `HTTP ${res.status}`;
    throw new ApiError(msg, res.status, data);
  }
  return res.data as T;
}

// ---------------------------------------------------------------------------
// 资源方法
// ---------------------------------------------------------------------------

export const api = {
  // ---- 服务器状态 ----
  serverStatus: () => window.api.serverStatus(),

  /** 重启服务器：停掉旧进程并重新拉起，返回 {running, error?}。 */
  restartServer: () => window.api.restartServer() as Promise<RestartResult>,

  // ---- workflows ----
  listWorkflows: () =>
    send<{ workflows: WorkflowSummary[] }>("GET", "/api/workflows"),

  // ---- settings（用户可编辑的运行时设置：各类型并发上限）----
  getSettings: () => send<import("./types").UserSettings>("GET", "/api/settings"),

  /** 更新设置（写回 config.json 并即时重建并发信号量，无需重启）。 */
  updateSettings: (body: import("./types").UserSettings) =>
    send<import("./types").UserSettings>("PUT", "/api/settings", body),

  getWorkflow: (id: string) =>
    send<WorkflowDetail>("GET", `/api/workflows/${encodeURIComponent(id)}`),

  /** 更新工作流配置（写回 workflow.yaml，服务端保留注释）。 */
  updateWorkflow: (id: string, body: UpdateWorkflowBody) =>
    send<WorkflowDetail>("PUT", `/api/workflows/${encodeURIComponent(id)}`, body),

  // ---- executions ----
  listExecutions: (params?: { workflow_id?: string; status?: string }) => {
    const qs = new URLSearchParams();
    if (params?.workflow_id) qs.set("workflow_id", params.workflow_id);
    if (params?.status) qs.set("status", params.status);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return send<{ executions: ExecutionState[] }>("GET", `/api/executions${suffix}`);
  },

  getExecution: (id: string) =>
    send<ExecutionState>("GET", `/api/executions/${encodeURIComponent(id)}`),

  createExecution: (body: CreateExecutionBody) =>
    send<ExecutionState>("POST", "/api/executions", body),

  cancelExecution: (id: string) =>
    send<ExecutionState>("POST", `/api/executions/${encodeURIComponent(id)}/cancel`),

  resumeExecution: (id: string, body: { from_stage: string; title?: string }) =>
    send<ExecutionState>(
      "POST",
      `/api/executions/${encodeURIComponent(id)}/resume`,
      body,
    ),

  deleteExecution: (id: string) =>
    send<{ deleted: string }>("DELETE", `/api/executions/${encodeURIComponent(id)}`),

  getContext: (id: string) =>
    send<Record<string, unknown>>("GET", `/api/executions/${encodeURIComponent(id)}/context`),

  // ---- logs ----
  getLogsJson: (id: string) =>
    send<ExecutionLogs>("GET", `/api/executions/${encodeURIComponent(id)}/logs.json`),

  getLogs: (id: string, opts?: { stage?: string; tail?: number }) => {
    const qs = new URLSearchParams();
    if (opts?.stage) qs.set("stage", opts.stage);
    if (opts?.tail !== undefined) qs.set("tail", String(opts.tail));
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return send<LogsResponse>("GET", `/api/executions/${encodeURIComponent(id)}/logs${suffix}`);
  },

  // ---- files ----
  listFiles: (id: string) =>
    send<FilesListResponse>("GET", `/api/executions/${encodeURIComponent(id)}/files`),

  readFile: (id: string, relPath: string) =>
    send<FileContentResponse>(
      "GET",
      `/api/executions/${encodeURIComponent(id)}/files?path=${encodeURIComponent(relPath)}`,
    ),

  // ---- SSE 日志流（订阅句柄）----
  subscribeLogs: (id: string, stage?: string, offset?: number) => window.api.subscribeLogs(id, stage, offset),
  unsubscribeLogs: (seq: number) => window.api.unsubscribeLogs(seq),
  onLogEvent: (channel: string, cb: (msg: { event: string; data: string }) => void) =>
    window.api.on(channel, cb),

  // ---- 本地文件夹打开（主进程 shell）----
  openInFinder: (absPath: string) => window.api.openInFinder(absPath),
  openInVSCode: (absPath: string) => window.api.openInVSCode(absPath),

  // ---- bilibili（经主进程调 SDK）----
  bili: {
    getStatus: () => window.api.bili.getStatus(),
    importChromeCookie: () => window.api.bili.importChromeCookie(),
    setCookie: (cookieObj: Record<string, string>) =>
      window.api.bili.setCookie(cookieObj),
    clearCookie: () => window.api.bili.clearCookie(),
    addFavorite: (user: import("./types").BiliFavoriteUser) =>
      window.api.bili.addFavorite(user),
    removeFavorite: (mid: number) => window.api.bili.removeFavorite(mid),
    searchUsers: (keyword: string) => window.api.bili.searchUsers(keyword),
    getUserInfo: (uid: number) => window.api.bili.getUserInfo(uid),
    getUserVideos: (
      uid: number,
      params?: { pn?: number; ps?: number; order?: string },
    ) => window.api.bili.getUserVideos(uid, params),
    checkSubtitles: (bvids: string[]) => window.api.bili.checkSubtitles(bvids),
    downloadSubtitle: (item: { bvid: string; title: string }) =>
      window.api.bili.downloadSubtitle(item),
    downloadSubtitles: (items: { bvid: string; title: string }[]) =>
      window.api.bili.downloadSubtitles(items),
    getFollowings: (
      uid: number,
      params?: { pn?: number; ps?: number; orderType?: "attention" | "default" },
    ) => window.api.bili.getFollowings(uid, params),
  },
};
