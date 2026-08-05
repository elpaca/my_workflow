/**
 * CombinedLogViewer.tsx - 环节详情：左命令/prompt + 右日志（两栏）。
 *
 * 展示选中环节实际执行的命令 / prompt（logs.json），直接以文本框呈现，
 * 不再使用可折叠卡片；右栏展示该环节的日志：
 *   - 环节 running  -> SSE 实时流（tail -f）
 *   - 环节已结束    -> 历史日志（一次性查询）
 *
 * 两栏独立滚动，容器定高，内容超出窗口时内部滚动。
 */
import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { qk, useExecutionLogs, useLogs } from "@/api/hooks";
import { useLogStream } from "@/api/useLogStream";
import { QueryState } from "@/components/common/QueryState";
import type { StageCommand } from "@/api/types";

const TYPE_LABEL: Record<string, string> = {
  script: "script",
  bash: "bash",
  agent: "agent",
};

interface Props {
  execId: string;
  stageId: string;
  /** 所查看环节的当前状态（决定该环节日志是否走实时流）。 */
  stageStatus?: string | undefined;
}

export function CombinedLogViewer({ execId, stageId, stageStatus }: Props) {
  const qc = useQueryClient();

  // 该环节日志：running 走 SSE 实时流，否则查历史日志
  const live = stageStatus === "running";
  // 运行中轮询 logs.json，保证左边命令/prompt 刷新（环节刚启动时能及时显示）。
  const logsQ = useExecutionLogs(execId, true, live ? 2000 : false);
  const stream = useLogStream(execId, live, stageId);
  const stageLogQ = useLogs(execId, { stage: stageId }, !live);

  // 切换环节时刷新 logs.json，避免左边命令/prompt 一直用旧缓存
  // （否则刚启动的环节会误显示“未运行 / 已跳过”）。
  const prevStageRef = useRef<string | null>(stageId);
  useEffect(() => {
    if (prevStageRef.current !== stageId) {
      prevStageRef.current = stageId;
      qc.invalidateQueries({ queryKey: qk.logsJson(execId) });
    }
  }, [qc, execId, stageId]);

  let logContent = "";
  if (live) {
    logContent = stream.content || "等待日志…";
  } else {
    logContent = stageLogQ.data?.content || "（无日志）";
  }

  // 右栏日志：内容变化时若 autoScroll 则滚到底
  const logRef = useRef<HTMLDivElement>(null);
  const [autoScroll, setAutoScroll] = useState(true);
  useEffect(() => {
    if (autoScroll && logRef.current) {
      logRef.current.scrollTop = logRef.current.scrollHeight;
    }
  }, [logContent, autoScroll]);

  const onLogScroll = () => {
    const el = logRef.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
    setAutoScroll(atBottom);
  };

  return (
    <div className="log-viewer-root">
      <div className="split-log">
        {/* 左栏：命令 / prompt */}
        <div className="split-log-pane split-log-left">
          <QueryState
            isLoading={logsQ.isLoading}
            error={logsQ.error}
            data={logsQ.data}
          >
            {(logs) => {
              const stage = logs?.stages.find((s) => s.id === stageId);
              if (!stage) return <div className="empty">（暂无命令记录）</div>;
              return <StageCommandBlocks stage={stage} />;
            }}
          </QueryState>
        </div>

        {/* 右栏：日志 */}
        <div
          className="split-log-pane split-log-right"
          ref={logRef}
          onScroll={onLogScroll}
        >
          <div className="cmdlog-block-title">日志</div>
          <pre className="cmdlog-pre cmdlog-pre-log">{logContent}</pre>
        </div>
      </div>
    </div>
  );
}

function StageCommandBlocks({ stage }: { stage: StageCommand }) {
  return (
    <>
      {stage.command ? (
        <div className="cmdlog-block">
          <div className="cmdlog-block-title">
            命令 · {TYPE_LABEL[stage.type] ?? stage.type}
          </div>
          <pre className="cmdlog-pre">{stage.command}</pre>
        </div>
      ) : stage.status === "skipped" ? (
        <div className="muted" style={{ fontSize: 12 }}>（未运行 / 已跳过）</div>
      ) : null}
      {stage.prompt ? (
        <div className="cmdlog-block cmdlog-block--prompt">
          <div className="cmdlog-block-title">Prompt</div>
          <pre className="cmdlog-pre">{stage.prompt}</pre>
        </div>
      ) : null}
      {!stage.command && !stage.prompt && stage.status !== "skipped" && (
        <div className="muted" style={{ fontSize: 12 }}>（该环节无命令记录）</div>
      )}
    </>
  );
}