/**
 * useLogStream.ts - SSE 实时日志流 hook。
 *
 * 解决原 execution-detail.js 的 SSE 三大问题：
 *   1. 历史日志丢失：先拉 tail 历史，再订阅增量，合流后不再清空。
 *   2. 日志累积在 ref + state：ref 供 SSE 回调追加（避免闭包陈旧），
 *      state 经 setState 触发重渲染（合并后整体替换）。
 *   3. 切换/卸载自动清理：useEffect 返回离订阅，避免重复订阅与泄漏。
 *
 * @param execId 执行 id
 * @param live    是否实时流（false 则整体禁用）
 * @param stage   可选环节 id；传入则追踪该环节日志（logs/{stage}.log），
 *                否则追踪合并日志（execution.log）
 */
import { useEffect, useRef, useState } from "react";
import { api } from "./client";

interface LogStream {
  content: string;
  streaming: boolean;
  error: string | null;
}

export function useLogStream(execId: string, live: boolean, stage?: string) {
  const [state, setState] = useState<LogStream>({
    content: "",
    streaming: false,
    error: null,
  });
  const contentRef = useRef("");
  const seqRef = useRef<number | null>(null);

  useEffect(() => {
    // 切换 exec/stage/live 时，清空上一次累积的日志内容，避免把上一环节的日志
    // 残留到当前环节（否则右侧会一直显示上一 stage 的内容，退出重进才恢复）。
    contentRef.current = "";
    setState({ content: "", streaming: false, error: null });
    if (!live) return;
    let cancelled = false;
    let unsubscribe: (() => void) | null = null;

    (async () => {
      try {
        const { seq, channel } = await api.subscribeLogs(execId, stage);
        if (cancelled) {
          api.unsubscribeLogs(seq);
          return;
        }
        seqRef.current = seq;
        setState((s) => ({ ...s, streaming: true, error: null }));

        unsubscribe = api.onLogEvent(channel, (msg) => {
          if (msg.event === "message") {
            contentRef.current += msg.data;
            if (!msg.data.endsWith("\n")) contentRef.current += "\n";
            setState((s) => ({ content: contentRef.current, streaming: true, error: s.error }));
          } else if (msg.event === "done") {
            setState((s) => ({ content: contentRef.current, streaming: false, error: s.error }));
          }
        });

        // 流结束 / 出错
        const endOff = api.onLogEvent(`${channel}:end`, () => {
          setState((s) => ({ content: contentRef.current, streaming: false, error: s.error }));
        });
        const errOff = api.onLogEvent(`${channel}:error`, (msg) => {
          const m = msg as unknown as { message?: string };
          setState({
            content: contentRef.current,
            streaming: false,
            error: m?.message || "日志流错误",
          });
        });
        // 合并卸载清理
        const base = unsubscribe;
        unsubscribe = () => {
          base?.();
          endOff();
          errOff();
        };
      } catch (e) {
        if (!cancelled) {
          setState((s) => ({ ...s, streaming: false, error: String(e) }));
        }
      }
    })();

    return () => {
      cancelled = true;
      if (seqRef.current != null) api.unsubscribeLogs(seqRef.current);
      unsubscribe?.();
      seqRef.current = null;
    };
  }, [execId, live, stage]);

  return state;
}