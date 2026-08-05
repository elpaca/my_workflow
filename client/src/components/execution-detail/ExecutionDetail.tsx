/**
 * ExecutionDetail.tsx - 执行详情：阶段时间线 + 日志(SSE)/context/文件。
 *
 * 关键改进（相对原 execution-detail.js）：
 *   - 轮询由 useExecution 的 refetchInterval 接管，active 时自动 2s 刷新。
 *   - 渲染声明式：state 变化只更新对应节点，不再全量 innerHTML 重绘，
 *     日志查看器滚动位置 / tab 内容天然保留。
 *   - running 状态直接读 state.status，不再靠 DOM 选择器猜测。
 *   - tab 状态为本地 React state，切换不触发轮询重渲染。
 *   - 取消/删除用 mutation + 确认框 + toast，替代 alert/confirm。
 *   - 阶段区与下方 tabs 内容区之间用隐形可拖拽分隔条（ResizableSplit），
 *     用户可手动调节两者比例。
 */
import { useLayoutEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  useCancelExecution,
  useDeleteExecution,
  useExecution,
  useResumeExecution,
} from "@/api/hooks";
import { ApiError } from "@/api/client";
import { isActive } from "@/api/types";
import { QueryState } from "@/components/common/QueryState";
import { StatusBadge } from "@/components/common/StatusBadge";
import { fmtTime } from "@/lib/format";
import { useUiStore } from "@/store/ui";
import { StageTimeline } from "./StageTimeline";
import { CombinedLogViewer } from "./CombinedLogViewer";
import { ContextViewer } from "./ContextViewer";
import { FileBrowser } from "./FileBrowser";
import { ResizableSplit } from "./ResizableSplit";

type Tab = "execution" | "context" | "files";

const TABS: { key: Tab; label: string }[] = [
  { key: "execution", label: "日志" },
  { key: "context", label: "上下文" },
  { key: "files", label: "文件" },
];

export function ExecutionDetail({ execId }: { execId: string }) {
  const navigate = useNavigate();
  const pushToast = useUiStore((s) => s.pushToast);
  const confirm = useUiStore((s) => s.confirm);
  const { data, isLoading, error } = useExecution(execId);
  const [tab, setTab] = useState<Tab>("execution");
  const [stageLog, setStageLog] = useState<string | null>(null);

  const cancelMut = useCancelExecution();
  const deleteMut = useDeleteExecution();
  const resumeMut = useResumeExecution();

  // 测量上 pane 内容（.exec-stage-pane）的自然高度，作为分隔条往下拖的上限
  // （maxFirst）：拖到刚好容纳时间轴内容即停止，避免下方留白。测量整个 pane
  // 内容包裹层而非 card 本身，以包含 card 的 margin；.exec-stage-card 已去掉
  // margin-bottom。内容变化（stage 状态/文案）时 ResizeObserver 重测。
  const stagePaneRef = useRef<HTMLDivElement>(null);
  const [stageMaxHeight, setStageMaxHeight] = useState<number | undefined>(undefined);
  useLayoutEffect(() => {
    const el = stagePaneRef.current;
    if (!el) return;
    const measure = () => setStageMaxHeight(el.offsetHeight);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [data]);

  // 自动跟随当前运行环节：默认选中 current_stage，当它切换到下一个环节时自动
  // 把日志切到新环节。仅当用户手动点选了非当前运行环节时停止跟随。
  const userPickedRef = useRef(false);
  useLayoutEffect(() => {
    if (!data || userPickedRef.current) return;
    const cur = data.current_stage;
    const target =
      cur ??
      [...data.stages].reverse().find((s) => s.started_at)?.id ??
      data.stages[0]?.id ??
      null;
    if (target && target !== stageLog) {
      setStageLog(target);
      setTab("execution");
    }
  }, [data, stageLog]);

  const onCancel = async () => {
    if (!(await confirm("确认取消该执行？", true))) return;
    try {
      await cancelMut.mutateAsync(execId);
      pushToast("info", "已请求取消");
    } catch (e) {
      pushToast("error", `取消失败：${e instanceof ApiError ? e.message : String(e)}`);
    }
  };

  const onDelete = async () => {
    if (!(await confirm("确认删除该执行记录及其工作目录？此操作不可恢复。", true)))
      return;
    try {
      await deleteMut.mutateAsync(execId);
      navigate("/executions");
    } catch (e) {
      pushToast("error", `删除失败：${e instanceof ApiError ? e.message : String(e)}`);
    }
  };

  const onResume = async (stageId: string) => {
    if (
      !(await confirm(
        `从环节 ${stageId} 开始重跑？将在当前执行上继续（复用原工作目录，保留已完成环节的上下文与产物）。`,
        true,
      ))
    )
      return;
    try {
      // Resume runs in place (same exec_id); stay on this page. The hook updates
      // the cached execution state so the UI immediately reflects running.
      await resumeMut.mutateAsync({ execId, fromStage: stageId });
    } catch (e) {
      pushToast("error", `重跑失败：${e instanceof ApiError ? e.message : String(e)}`);
    }
  };

  return (
    <QueryState isLoading={isLoading} error={error} data={data}>
      {(state) => {
        const running = isActive(state.status);
        return (
          <div className="exec-detail">
            <div className="row between mb16">
              <div className="row" style={{ gap: 10, minWidth: 0 }}>
                <button
                  className="icon-btn"
                  onClick={() => navigate("/executions")}
                  title="返回列表"
                  aria-label="返回列表"
                >
                  {/* macOS 原生返回箭头（chevron-left） */}
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 16 16"
                    fill="none"
                    aria-hidden="true"
                  >
                    <path
                      d="M10 3L5 8l5 5"
                      stroke="currentColor"
                      strokeWidth="1.8"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </button>
                <div style={{ minWidth: 0 }}>
                  {/* 显示名优先 title，无则回退 id；有 title 时另起一行小字显示 id 供定位。 */}
                  <h1
                    style={{
                      fontSize: 16,
                      margin: 0,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {state.title || state.id}
                  </h1>
                  {state.title && (
                    <div className="muted mono" style={{ fontSize: 11 }}>
                      {state.id}
                    </div>
                  )}
                </div>
              </div>
              <div className="row" style={{ gap: 8, flexShrink: 0 }}>
                <StatusBadge status={state.status} />
                {running && (
                  <button
                    className="btn danger sm"
                    onClick={onCancel}
                    disabled={cancelMut.isPending}
                  >
                    取消
                  </button>
                )}
                {!running && (
                  <button
                    className="btn secondary sm"
                    onClick={onDelete}
                    disabled={deleteMut.isPending}
                  >
                    删除
                  </button>
                )}
              </div>
            </div>

            <div className="card mb16">
              <div className="row" style={{ gap: 24, flexWrap: "wrap" }}>
                <div>
                  <span className="muted">工作流：</span>
                  <span>{state.workflow_name || state.workflow_id}</span>
                  <span className="muted mono" style={{ fontSize: 11, marginLeft: 6 }}>
                    {state.workflow_id}
                  </span>
                </div>
                <div>
                  <span className="muted">创建：</span>
                  {fmtTime(state.created_at)}
                </div>
                {state.started_at && (
                  <div>
                    <span className="muted">开始：</span>
                    {fmtTime(state.started_at)}
                  </div>
                )}
                {state.finished_at && (
                  <div>
                    <span className="muted">结束：</span>
                    {fmtTime(state.finished_at)}
                  </div>
                )}
              </div>
              {state.error && (
                <div className="error-banner mt8">{state.error}</div>
              )}
            </div>

            <h2>阶段</h2>
            <ResizableSplit
              direction="vertical"
              initialRatio={0.4}
              minFirst={80}
              maxFirst={stageMaxHeight}
              minSecond={140}
              storageKey="my_workflow:exec_detail:split"
            >
              <div className="exec-stage-pane" ref={stagePaneRef}>
                <div className="card exec-stage-card">
                  <StageTimeline
                    state={state}
                    resumable={!running}
                    onResume={onResume}
                    onViewStageLog={(sid) => {
                      // 手动点选非当前运行环节 -> 停止自动跟随；点选当前运行环节则保持跟随。
                      if (state.current_stage !== sid) userPickedRef.current = true;
                      setStageLog(sid);
                      setTab("execution");
                    }}
                  />
                </div>
              </div>

              <div className="exec-tab-pane">
                <div className="tabs">
                  {TABS.map((t) => (
                    <button
                      key={t.key}
                      className={`tab ${tab === t.key ? "active" : ""}`}
                      onClick={() => setTab(t.key)}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>

                <div className="exec-tab-body">
                  {tab === "execution" &&
                    (stageLog ? (
                      <div className="log-viewer-wrap">
                        <CombinedLogViewer
                          execId={execId}
                          stageId={stageLog}
                          stageStatus={
                            state.stages.find((s) => s.id === stageLog)?.status
                          }
                        />
                      </div>
                    ) : (
                      <div className="empty" style={{ padding: 24 }}>（暂无阶段）</div>
                    ))}
                  {tab === "context" && <ContextViewer execId={execId} />}
                  {tab === "files" && <FileBrowser execId={execId} />}
                </div>
              </div>
            </ResizableSplit>
          </div>
        );
      }}
    </QueryState>
  );
}
