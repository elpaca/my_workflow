/**
 * ServerConnectionMonitor.tsx - 后台监测服务器连接，异常时弹 toast。
 *
 * 取代原侧栏常驻的连接状态指示器：本地应用无需常亮一盏灯，仅在连接真正
 * 断开 / 恢复时给一个 toast 提示即可。
 *
 * - 每 5s 轮询 /api/health（经主进程 probeServer，服务器挂了也能探到）。
 * - 状态翻转时弹 toast：断开 -> error，恢复 -> success。首次加载不弹
 *   （避免启动瞬间误报），但若启动时服务器就不可用则弹一次 error。
 * - 菜单栏「重启服务器」期间抑制翻转 toast（由菜单事件单独反馈），
 *   避免重启过程的短暂断开触发误报。
 */
import { useEffect, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/api/client";
import { useUiStore } from "@/store/ui";

const DISCONNECT_MSG = "无法连接服务器，请检查服务器是否在运行";

export function ServerConnectionMonitor() {
  const pushToast = useUiStore((s) => s.pushToast);
  const qc = useQueryClient();
  const prevRef = useRef<boolean | null>(null);
  const restartingRef = useRef(false);

  const { data } = useQuery({
    queryKey: ["server-status"],
    queryFn: () => api.serverStatus(),
    refetchInterval: 5000,
    staleTime: 4000,
  });
  // undefined = 首次加载未完成，不判定；boolean = 已探到连接状态。
  const running = data?.running;

  // 连接状态翻转 -> 弹 toast（重启期间只同步状态不弹）。
  useEffect(() => {
    if (running === undefined) return;
    if (restartingRef.current) {
      prevRef.current = running;
      return;
    }
    if (prevRef.current === null) {
      prevRef.current = running;
      if (!running) pushToast("error", DISCONNECT_MSG);
      return;
    }
    if (prevRef.current !== running) {
      prevRef.current = running;
      if (running) pushToast("success", "服务器已连接");
      else pushToast("error", DISCONNECT_MSG);
    }
  }, [running, pushToast]);

  // macOS 菜单栏「重启服务器」事件：started 置抑制标志 + 提示，
  // result 给最终结果 toast 并同步状态。
  useEffect(() => {
    const offStarted = window.api.on("server:restart-started", () => {
      restartingRef.current = true;
      pushToast("info", "正在重启服务器…");
    });
    const offResult = window.api.on<{ running: boolean; error?: string }>(
      "server:restart-result",
      (res) => {
        restartingRef.current = false;
        prevRef.current = res.running;
        if (res.running) pushToast("success", "服务器已重启");
        else pushToast("error", `服务器重启失败：${res.error ?? "未知错误"}`);
        qc.invalidateQueries({ queryKey: ["server-status"] });
      },
    );
    return () => {
      offStarted();
      offResult();
    };
  }, [pushToast, qc]);

  return null;
}
