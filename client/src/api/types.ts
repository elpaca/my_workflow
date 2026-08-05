/**
 * types.ts - 与服务端 Pydantic 模型对齐的 TypeScript 类型。
 *
 * 服务端 app/models.py 是 single source of truth；此处手写对齐。
 * 字段命名与 API JSON (model_dump mode="json") 完全一致。
 * datetime 在 JSON 中序列化为 ISO 字符串。
 */

// ---- Stage / Workflow 配置 ----

export type StageType = "script" | "bash" | "agent";

/** workflow.yaml 中声明的默认输入键（仅供前端预填，不校验）。 */
export interface WorkflowInput {
  key: string;
  value?: string;
  description?: string;
}

export interface WorkflowStageSummary {
  id: string;
  name: string | null;
  type: StageType;
  description: string | null;
  // 按 type 可选出现的字段
  script?: string; // script
  run?: string; // bash
  prompt?: string; // agent
  engine?: string; // agent，默认 "pi"
  model?: string; // agent
  thinking?: string; // agent
  concurrency?: number; // 跨执行并发上限（信号量），未设置则不限
}

export interface WorkflowSummary {
  id: string;
  name: string;
  description: string | null;
  version: string | null;
  stage_count: number;
  stage_ids: string[];
}

export interface WorkflowDetail {
  id: string;
  name: string;
  description: string | null;
  version: string | null;
  /** 执行显示名模板（Jinja，服务端渲染）；未设置或渲染失败时客户端回退显示执行 id。 */
  execution_title: string | null;
  inputs: WorkflowInput[];
  stages: WorkflowStageSummary[];
}

// ---- Execution 状态 ----

export type StageStatus =
  | "pending"
  | "running"
  | "completed"
  | "failed"
  | "skipped"
  | "cancelled";

export type ExecutionStatus =
  | "pending"
  | "running"
  | "completed"
  | "failed"
  | "cancelled";

/** 一个执行是否处于"活跃"状态（需要轮询 / 日志流）。 */
export function isActive(status: ExecutionStatus): boolean {
  return status === "running" || status === "pending";
}

export interface StageState {
  id: string;
  name: string;
  status: StageStatus;
  started_at: string | null; // ISO
  finished_at: string | null; // ISO
  error: string | null;
}

export interface ExecutionState {
  id: string;
  workflow_id: string;
  workflow_name: string;
  inputs: Record<string, string>;
  stage_range: string[] | null;
  status: ExecutionStatus;
  current_stage: string | null;
  stages: StageState[];
  work_dir: string;
  exec_dir: string;
  created_at: string; // ISO
  started_at: string | null;
  finished_at: string | null;
  error: string | null;
  title: string | null;
}

// ---- API 请求/响应体 ----

export interface CreateExecutionBody {
  workflow: string;
  inputs: Record<string, string>;
  stage_range?: string[] | null;
  title?: string;
}

export interface LogsResponse {
  content: string;
  exists: boolean;
  /** 整个日志文件当前字节大小，作为 SSE 订阅起点 offset。 */
  size: number;
}

/** 每个环节实际执行的命令 / prompt（logs.json）记录。 */
export interface StageCommand {
  id: string;
  name: string;
  type: StageType;
  command: string | null;
  prompt: string | null;
  status: StageStatus;
  started_at: string | null; // ISO
  finished_at: string | null; // ISO
}

/** 每次执行的 logs.json：各环节命令/prompt 记录。 */
export interface ExecutionLogs {
  exists: boolean;
  execution_id: string;
  workflow_id: string;
  workflow_name: string;
  created_at: string; // ISO
  stages: StageCommand[];
}

export interface FilesListResponse {
  files: string[];
}

export interface FileContentResponse {
  path: string;
  content: string;
}

// ---- preload 暴露的 window.api 类型 ----

/** HTTP 代理响应（经主进程）。 */
export interface ProxyResponse {
  status: number;
  data: unknown;
  error?: string;
}

export interface ServerStatus {
  running: boolean;
  baseUrl: string;
}

/** 重启服务端结果。 */
export interface RestartResult {
  running: boolean;
  error?: string;
}

/** SSE 订阅句柄。 */
export interface SseSubscription {
  seq: number;
  channel: string;
}

/** SSE 事件（经主进程转发）。 */
export interface SseMessage {
  event: string;
  data: string;
}

interface MyWorkflowApi {
  request: (method: string, urlPath: string, body?: unknown) => Promise<ProxyResponse>;
  serverStatus: () => Promise<ServerStatus>;
  restartServer: () => Promise<RestartResult>;
  getPathForFile: (file: File) => string;
  subscribeLogs: (execId: string, stage?: string, offset?: number) => Promise<SseSubscription>;
  unsubscribeLogs: (seq: number) => Promise<void>;
  /** 监听某 channel，返回取消监听函数。 */
  on: (channel: string, cb: (msg: SseMessage) => void) => () => void;
}

declare global {
  interface Window {
    api: MyWorkflowApi;
  }
}
