/**
 * types.ts - 与服务器 Pydantic 模型对齐的 TypeScript 类型。
 *
 * 服务器 app/models.py 是 single source of truth；此处手写对齐。
 * 字段命名与 API JSON (model_dump mode="json") 完全一致。
 * datetime 在 JSON 中序列化为 ISO 字符串。
 */

// ---- Stage / Workflow 配置 ----

export type StageType = "script" | "bash" | "agent";

/** 用户设置（~/.my_workflow/config.json）：各类型 stage 的全局并发上限。 */
export interface UserSettings {
  concurrency: {
    /** key 为 StageType，value 为正整数上限或 null（不限）。 */
    by_type: Record<string, number | null>;
  };
}

/** workflow.yaml 中声明的默认输入键（仅供前端预填，不校验）。 */
export interface WorkflowInput {
  key: string;
  value?: string;
  description?: string;
}

/** 编辑表单内部使用的输入行：全 string，空串 = 未设置（避免 exactOptionalPropertyTypes 下给可选字段赋 null/undefined）。 */
export interface WorkflowInputForm {
  key: string;
  value: string;
  description: string;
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

// 编辑表单内部使用的 stage 类型。与服务端返回的 WorkflowStageSummary 结构一致，
// 但可选字段显式包含 undefined（exactOptionalPropertyTypes 下，赋 undefined
// 需要 "T | undefined" 而非 "?: T"），以表达「未设置」语义。
export interface WorkflowStageForm {
  id: string;
  name: string | null;
  type: StageType;
  description: string | null;
  script: string | undefined;
  run: string | undefined;
  prompt: string | undefined;
  engine: string | undefined;
  model: string | undefined;
  thinking: string | undefined;
  concurrency: number | undefined;
}

/** 从服务端 summary 转成表单 state（补齐 undefined 字段，便于直接修改）。 */
export function toStageForm(s: WorkflowStageSummary): WorkflowStageForm {
  return {
    id: s.id,
    name: s.name,
    type: s.type,
    description: s.description,
    script: s.script,
    run: s.run,
    prompt: s.prompt,
    engine: s.engine,
    model: s.model,
    thinking: s.thinking,
    concurrency: s.concurrency,
  };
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
  /** 执行显示名模板（Jinja，服务器渲染）；未设置或渲染失败时客户端回退显示执行 id。 */
  execution_title: string | null;
  /** 工作流文件夹绝对路径（供「在 Finder / VS Code 打开」用）。 */
  dir: string;
  inputs: WorkflowInput[];
  stages: WorkflowStageSummary[];
}

/** PUT /api/workflows/{id} 请求体：完整 workflow 配置（不含 dir/id）。 stages / inputs 用服务端格式（可选字段，按需出现）。 */
export interface UpdateWorkflowBody {
  name: string;
  description: string | null;
  version: string | null;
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

// ---- Bilibili 集成 ----

/** Bilibili cookie 状态（脱敏）。 */
export interface BiliStatus {
  hasCookie: boolean;
  source: "chrome" | "manual" | "none";
  sessdataPreview: string;
  dedeuserid: string;
  favorites: BiliFavoriteUser[];
}

/** 收藏的 UP 主。 */
export interface BiliFavoriteUser {
  mid: number;
  name: string;
  face: string;
  sign: string;
}

/** 搜索结果项（主进程从 SDK 转发）。 */
export interface BiliSearchedUser {
  mid: number;
  uname: string;
  usign: string;
  upic: string;
  fans: number;
  videos: number;
  level: number;
}

/** 用户信息。 */
export interface BiliUserInfo {
  mid: number;
  name: string;
  face: string;
  sign: string;
  level: number;
}

/** 投稿视频列表项。 */
export interface BiliVideo {
  bvid: string;
  aid: number;
  title: string;
  pic: string;
  /** 发布时间戳（秒）。 */
  created: number;
  play: number;
  video_review: number;
  review: number;
  favorites: number;
  description: string;
  length: string;
  comment: number;
  typeid: number;
  typename: string;
  author: string;
  mid: number;
}

/** 字幕下载单项结果。 */
export interface BiliSubtitleResult {
  bvid: string;
  title: string;
  success: boolean;
  subtitlePath?: string;
  lan?: string;
  lanDoc?: string;
  error?: string;
}

/** 关注列表项（登录用户关注了哪些 UP 主）。 */
export interface BiliFollowing {
  mid: number;
  uname: string;
  face: string;
  sign: string;
  /** 关注属性：0=未关注, 2=普通关注, 6=互相关注。特别关注看 special 字段。 */
  attribute: number;
  /** 关注时间戳（秒）。 */
  mtime: number;
  /** 是否特别关注（1=是）。 */
  special: number;
}

/** 主进程 IPC 返回的信封。 */
export interface BiliResult<T> {
  ok: boolean;
  error?: string;
  code?: number;
  data?: T;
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

/** 重启服务器结果。 */
export interface RestartResult {
  running: boolean;
  error?: string;
}

/** SSE 订阅句柄。 */
export interface SseSubscription {
  seq: number;
  channel: string;
}

interface MyWorkflowApi {
  request: (method: string, urlPath: string, body?: unknown) => Promise<ProxyResponse>;
  serverStatus: () => Promise<ServerStatus>;
  restartServer: () => Promise<RestartResult>;
  getPathForFile: (file: File) => string;
  subscribeLogs: (execId: string, stage?: string, offset?: number) => Promise<SseSubscription>;
  unsubscribeLogs: (seq: number) => Promise<void>;
  /** 监听某 channel，返回取消监听函数。 */
  on: <T = unknown>(channel: string, cb: (msg: T) => void) => () => void;
  /** 在 Finder 中显示文件夹（macOS）。 */
  openInFinder: (absPath: string) => Promise<{ ok: boolean; error?: string }>;
  /** 用 VS Code 打开文件夹（未安装则回退到 Finder）。 */
  openInVSCode: (absPath: string) => Promise<{ ok: boolean; error?: string }>;
  /** Bilibili 集成。 */
  bili: {
    getStatus: () => Promise<BiliStatus>;
    importChromeCookie: () => Promise<{ ok: boolean; error?: string }>;
    setCookie: (
      cookieObj: Record<string, string>,
    ) => Promise<{ ok: boolean; error?: string }>;
    clearCookie: () => Promise<{ ok: boolean }>;
    addFavorite: (
      user: BiliFavoriteUser,
    ) => Promise<{ ok: boolean; favorites: BiliFavoriteUser[] }>;
    removeFavorite: (
      mid: number,
    ) => Promise<{ ok: boolean; favorites: BiliFavoriteUser[] }>;
    searchUsers: (
      keyword: string,
    ) => Promise<{
      ok: boolean;
      error?: string;
      users: BiliSearchedUser[];
    }>;
    getUserInfo: (
      uid: number,
    ) => Promise<{ ok: boolean; error?: string; info?: BiliUserInfo }>;
    getUserVideos: (
      uid: number,
      params?: { pn?: number; ps?: number; order?: string },
    ) => Promise<{
      ok: boolean;
      error?: string;
      total?: number;
      videos?: BiliVideo[];
    }>;
    checkSubtitles: (
      bvids: string[],
    ) => Promise<{
      ok: boolean;
      results: Record<string, { hasSubtitle: boolean; count: number }>;
    }>;
    /** 下载单个视频字幕（供渲染层逐条调用驱动进度条）。 */
    downloadSubtitle: (
      item: { bvid: string; title: string },
    ) => Promise<{ ok: boolean; result: BiliSubtitleResult }>;
    downloadSubtitles: (
      items: { bvid: string; title: string }[],
    ) => Promise<{ ok: boolean; results: BiliSubtitleResult[] }>;
    /** 获取登录用户关注列表。orderType: attention=按关注时间, default=最常访问。 */
    getFollowings: (
      uid: number,
      params?: { pn?: number; ps?: number; orderType?: "attention" | "default" },
    ) => Promise<{
      ok: boolean;
      error?: string;
      total?: number;
      list?: BiliFollowing[];
    }>;
  };
}

declare global {
  interface Window {
    api: MyWorkflowApi;
  }
}
