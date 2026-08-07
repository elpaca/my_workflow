/**
 * hooks.ts - React Query 数据 hooks。
 *
 * 设计要点：
 *   - 所有服务器状态走 React Query：自动缓存 / 去重 / 失效 / 重试。
 *   - 执行详情在 active 状态自动轮询（refetchInterval），完成即停--
 *     消灭手写 setInterval 与清理逻辑。
 *   - queryKey 约定为层级数组，便于精确失效（如取消/删除后刷新）。
 *   - 创建/取消/删除用 mutation，成功后失效相关 query。
 */

import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { ApiError, api } from "./client";
import {
  isActive,
  type CreateExecutionBody,
  type ExecutionLogs,
  type ExecutionState,
  type FileContentResponse,
  type FilesListResponse,
  type LogsResponse,
  type UpdateWorkflowBody,
  type WorkflowDetail,
  type WorkflowSummary,
} from "./types";

// ---- query key 工厂：集中管理，避免散落字符串 ----
export const qk = {
  workflows: ["workflows"] as const,
  workflow: (id: string) => ["workflows", id] as const,
  executions: (params?: { workflow_id?: string; status?: string }) =>
    ["executions", params ?? {}] as const,
  execution: (id: string) => ["executions", id] as const,
  context: (id: string) => ["executions", id, "context"] as const,
  files: (id: string) => ["executions", id, "files"] as const,
  logs: (id: string, stage?: string) =>
    ["executions", id, "logs", stage ?? "_merged"] as const,
  logsJson: (id: string) => ["executions", id, "logs.json"] as const,
};

const retryFn = (failureCount: number, err: unknown) => {
  if (err instanceof ApiError && err.status >= 400 && err.status < 500) return false;
  return failureCount < 2;
};

// ---- settings ----

/** 用户设置（各类型 stage 全局并发上限）。 */
export function useSettings() {
  return useQuery<import("./types").UserSettings>({
    queryKey: ["settings"],
    queryFn: () => api.getSettings(),
    staleTime: 10_000,
    retry: retryFn,
  });
}

/** 更新设置：写回 config.json 并即时重建并发信号量。成功后刷新缓存。 */
export function useUpdateSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: import("./types").UserSettings) => api.updateSettings(body),
    onSuccess: (data) => {
      qc.setQueryData(["settings"], data);
    },
  });
}
// ---- workflows ----

export function useWorkflows() {
  return useQuery<{ workflows: WorkflowSummary[] }>({
    queryKey: qk.workflows,
    queryFn: () => api.listWorkflows(),
    staleTime: 5_000,
    retry: retryFn,
  });
}

export function useWorkflow(id: string | null) {
  return useQuery<WorkflowDetail>({
    queryKey: id ? qk.workflow(id) : ["workflows", "_none"],
    queryFn: () => api.getWorkflow(id!),
    enabled: !!id,
    staleTime: 5_000,
    retry: retryFn,
  });
}

/** 更新工作流配置：成功后刷新该工作流详情 + 列表。 */
export function useUpdateWorkflow() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (vars: { id: string; body: UpdateWorkflowBody }) =>
      api.updateWorkflow(vars.id, vars.body),
    onSuccess: (wf, vars) => {
      qc.setQueryData(qk.workflow(vars.id), wf);
      qc.invalidateQueries({ queryKey: qk.workflows });
    },
  });
}

// ---- executions ----

export function useExecutions(
  params?: {
    workflow_id?: string;
    status?: string;
  },
  opts?: {
    /** 有 active（running/pending）执行时的轮询间隔（ms）；无 active 则停止轮询。 */
    pollWhenActive?: number;
  },
) {
  const interval = opts?.pollWhenActive;
  return useQuery<{ executions: ExecutionState[] }>({
    queryKey: qk.executions(params),
    queryFn: () => api.listExecutions(params),
    staleTime: 5_000,
    refetchInterval: interval
      ? (query) => {
          const data = query.state.data;
          return data?.executions.some((e) => isActive(e.status))
            ? interval
            : false;
        }
      : false,
    retry: retryFn,
  });
}

/**
 * 执行详情：active(running/pending) 时每 2s 自动轮询，终态停止。
 * React Query 保证同一 key 的并发请求去重，路由切换自动卸载停止。
 */
export function useExecution(id: string) {
  return useQuery<ExecutionState>({
    queryKey: qk.execution(id),
    queryFn: () => api.getExecution(id),
    refetchInterval: (query) => {
      const state = query.state.data;
      return state && (state.status === "running" || state.status === "pending")
        ? 2000
        : false;
    },
    staleTime: 1_000,
    retry: retryFn,
  });
}

// ---- context / files / logs（按需查询）----

export function useContext(id: string, enabled = true) {
  return useQuery<Record<string, unknown>>({
    queryKey: qk.context(id),
    queryFn: () => api.getContext(id),
    enabled,
    staleTime: 10_000,
    retry: retryFn,
  });
}

export function useFiles(id: string, enabled = true) {
  return useQuery<FilesListResponse>({
    queryKey: qk.files(id),
    queryFn: () => api.listFiles(id),
    enabled,
    staleTime: 10_000,
    retry: retryFn,
  });
}

export function useLogs(
  id: string,
  opts?: { stage?: string; tail?: number },
  enabled = true,
) {
  return useQuery<LogsResponse>({
    queryKey: qk.logs(id, opts?.stage),
    queryFn: () => api.getLogs(id, opts),
    enabled,
    staleTime: 2_000,
    retry: retryFn,
  });
}

export function useExecutionLogs(
  id: string,
  enabled = true,
  refetchInterval: number | false = false,
) {
  return useQuery<ExecutionLogs>({
    queryKey: qk.logsJson(id),
    queryFn: () => api.getLogsJson(id),
    enabled,
    staleTime: 2_000,
    refetchInterval,
    retry: retryFn,
  });
}

export function useFileContent(id: string, relPath: string | null) {
  return useQuery<FileContentResponse>({
    queryKey: ["executions", id, "file", relPath],
    queryFn: () => api.readFile(id, relPath!),
    enabled: !!relPath,
    staleTime: 5_000,
    retry: retryFn,
  });
}

// ---- mutations ----

export function useCreateExecution() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateExecutionBody) => api.createExecution(body),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["executions"] });
    },
  });
}

export function useCancelExecution() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.cancelExecution(id),
    onSuccess: (state) => {
      qc.setQueryData(qk.execution(state.id), state);
      qc.invalidateQueries({ queryKey: ["executions"] });
    },
  });
}

export function useResumeExecution() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (vars: { execId: string; fromStage: string; title?: string }) =>
      api.resumeExecution(vars.execId, {
        from_stage: vars.fromStage,
        ...(vars.title ? { title: vars.title } : {}),
      }),
    onSuccess: (state, vars) => {
      // Resume now runs in place (same exec_id), so refresh this execution's
      // cached state immediately and drop stale logs (re-run stages' logs were
      // truncated server-side).
      qc.setQueryData(qk.execution(vars.execId), state);
      qc.invalidateQueries({ queryKey: qk.execution(vars.execId) });
      qc.invalidateQueries({ queryKey: ["executions", vars.execId, "logs"] });
      qc.invalidateQueries({ queryKey: qk.logsJson(vars.execId) });
      qc.invalidateQueries({ queryKey: ["executions"] });
    },
  });
}

export function useDeleteExecution() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.deleteExecution(id),
    onSuccess: (_data, id) => {
      qc.removeQueries({ queryKey: qk.execution(id) });
      qc.invalidateQueries({ queryKey: ["executions"] });
    },
  });
}

// ---- bilibili ----

/** 主页状态：cookie 状态 + 收藏列表。 */
export function useBiliStatus() {
  return useQuery<import("./types").BiliStatus>({
    queryKey: ["bili", "status"],
    queryFn: () => api.bili.getStatus(),
    staleTime: 0,
  });
}

/** 用户投稿视频。order: pubdate | click | stow。无限滚动分页（pn 递增）。 */
export function useBiliUserVideos(
  uid: number,
  order: string,
  enabled = true,
) {
  return useInfiniteQuery({
    queryKey: ["bili", "videos", uid, order],
    queryFn: async ({
      pageParam,
    }): Promise<{ total: number; videos: import("./types").BiliVideo[] }> => {
      const res = await api.bili.getUserVideos(uid, { pn: pageParam, ps: 30, order });
      if (!res.ok) throw new Error(res.error || "获取视频失败");
      return { total: res.total ?? 0, videos: res.videos ?? [] };
    },
    initialPageParam: 1,
    getNextPageParam: (lastPage, allPages, lastPageParam) => {
      const loaded = allPages.reduce((s, p) => s + p.videos.length, 0);
      return loaded < lastPage.total ? lastPageParam + 1 : undefined;
    },
    enabled,
    staleTime: 60_000,
    retry: false,
  });
}

/**
 * 登录用户的关注列表。无限滚动分页。
 * orderType: "attention"=最新关注（按关注时间倒序）, "default"=最常访问（bilibili 综合排序）。
 */
export function useBiliFollowings(
  uid: number,
  orderType: "attention" | "default",
  enabled = true,
) {
  return useInfiniteQuery({
    queryKey: ["bili", "followings", uid, orderType],
    queryFn: async ({
      pageParam,
    }): Promise<{ total: number; list: import("./types").BiliFollowing[] }> => {
      const res = await api.bili.getFollowings(uid, {
        pn: pageParam,
        ps: 50,
        orderType,
      });
      if (!res.ok) throw new Error(res.error || "获取关注列表失败");
      return { total: res.total ?? 0, list: res.list ?? [] };
    },
    initialPageParam: 1,
    getNextPageParam: (lastPage, allPages, lastPageParam) => {
      const loaded = allPages.reduce((s, p) => s + p.list.length, 0);
      return loaded < lastPage.total ? lastPageParam + 1 : undefined;
    },
    enabled,
    staleTime: 60_000,
    retry: false,
  });
}

/** 从 Chrome 导入 cookie。 */
export function useImportChromeCookie() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.bili.importChromeCookie(),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["bili"] }),
  });
}

/** 手动填 cookie。 */
export function useSetBiliCookie() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (cookieObj: Record<string, string>) =>
      api.bili.setCookie(cookieObj),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["bili"] }),
  });
}

/** 清除 cookie。 */
export function useClearBiliCookie() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.bili.clearCookie(),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["bili"] }),
  });
}

/** 收藏 / 取消收藏 UP 主。 */
export function useToggleFavorite() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (vars: {
      user: import("./types").BiliFavoriteUser;
      add: boolean;
    }) => {
      if (vars.add) return api.bili.addFavorite(vars.user);
      return api.bili.removeFavorite(vars.user.mid);
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["bili", "status"] }),
  });
}
