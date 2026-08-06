/**
 * UserVideos.tsx - UP 主投稿视频列表。
 *
 * 功能：
 *   - 排序：发布时间 / 播放量 / 收藏
 *   - 视图：列表 / 网格（B站多列）切换
 *   - 多选后「导入字幕工作流」：批量下载中文字幕 -> 创建 subtitle_summary 执行
 *   - 已转换检测：查 subtitle_summary 工作的已完成执行，按标题匹配
 *   - 无字幕视频提示
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import {
  useBiliUserVideos,
  useExecutions,
} from "@/api/hooks";
import { api } from "@/api/client";
import { BackButton } from "@/components/common/BackButton";
import { QueryState } from "@/components/common/QueryState";
import { useNav } from "@/lib/nav";
import { useUiStore } from "@/store/ui";
import type { BiliVideo, ExecutionState } from "@/api/types";

type ViewMode = "list" | "grid";
type SortOrder = "pubdate" | "click" | "stow";

const SORT_LABELS: Record<SortOrder, string> = {
  pubdate: "最新发布",
  click: "最多播放",
  stow: "最多收藏",
};

export function UserVideos() {
  const { uid } = useParams();
  const nav = useNav();
  const pushToast = useUiStore((s) => s.pushToast);
  const confirm = useUiStore((s) => s.confirm);
  const qc = useQueryClient();

  const uidNum = uid ? Number(uid) : 0;
  const [order, setOrder] = useState<SortOrder>("pubdate");
  const [view, setView] = useState<ViewMode>("grid");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [importing, setImporting] = useState(false);

  const videosQ = useBiliUserVideos(uidNum, order, uidNum > 0);
  const videos = useMemo(
    () => videosQ.data?.pages.flatMap((p) => p.videos) ?? [],
    [videosQ.data],
  );
  const total = videosQ.data?.pages[0]?.total ?? 0;
  const { fetchNextPage, hasNextPage, isFetchingNextPage } = videosQ;
  const sentinelRef = useRef<HTMLDivElement>(null);

  // 滚动到底部自动加载下一页。root 设为最近的可滚动祖先（.content），
  // 配合 rootMargin 提前 300px 触发，体验更流畅。
  useEffect(() => {
    const el = sentinelRef.current;
    if (!el) return;
    let root: Element | null = el.parentElement;
    while (root) {
      if (/(auto|scroll)/.test(getComputedStyle(root).overflowY)) break;
      root = root.parentElement;
    }
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting && hasNextPage && !isFetchingNextPage) {
          fetchNextPage();
        }
      },
      { root: root as Element | null, rootMargin: "300px" },
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  // 取用户名（从首个视频的 author 字段；列表为空时用 uid）
  const upName = videos[0]?.author ?? `UID ${uidNum}`;

  // 已转换检测：查 subtitle_summary 工作流的执行，按标题匹配。
  // 不传 title 时由 workflow 的 execution_title 模板渲染，格式为
  // "{up_name} - {subtitle_path | stem}"，stem 即字幕文件名（去后缀），
  // 等于 sanitizeFn(video.title)。故以 "upName - " 为前缀提取 stem，
  // 再用 sanitizeFn(v.title) 匹配。
  const execsQ = useExecutions({ workflow_id: "subtitle_summary" });
  const convertedMap = useMemo(() => {
    const map = new Map<string, ExecutionState>();
    const execs = execsQ.data?.executions ?? [];
    const prefix = `${upName} - `;
    for (const e of execs) {
      if (!e.title || !e.title.startsWith(prefix)) continue;
      const stem = e.title.slice(prefix.length);
      map.set(stem, e);
    }
    return map;
  }, [execsQ.data, upName]);

  const toggleSelect = (bvid: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(bvid)) next.delete(bvid);
      else next.add(bvid);
      return next;
    });
  };

  const allSelected = videos.length > 0 && videos.every((v) => selected.has(v.bvid));

  const onImport = async () => {
    const picked = videos.filter((v) => selected.has(v.bvid));
    if (picked.length === 0) {
      pushToast("error", "请先选择视频");
      return;
    }
    const ok = await confirm(
      `将下载 ${picked.length} 个视频的中文字幕并创建字幕摘要执行，确认？`,
    );
    if (!ok) return;

    setImporting(true);
    try {
      // 1. 下载字幕（主进程完成，返回 subtitlePath）
      const dlRes = await api.bili.downloadSubtitles(
        picked.map((v) => ({ bvid: v.bvid, title: v.title })),
      );
      const okResults = dlRes.results.filter((r) => r.success);
      const noSub = dlRes.results.filter((r) => !r.success);

      if (noSub.length > 0) {
        pushToast(
          "info",
          `${noSub.length} 个视频无字幕：${noSub.map((r) => r.title.slice(0, 20)).join("、")}`,
        );
      }

      // 2. 逐个创建执行
      let created = 0;
      let failed = 0;
      for (const r of okResults) {
        try {
          await api.createExecution({
            workflow: "subtitle_summary",
            inputs: {
              subtitle_path: r.subtitlePath!,
              up_name: upName,
            },
            // 不传 title：用 workflow 的 execution_title 模板渲染
            //（"{up_name} - {subtitle_path | stem}"），执行列表以此作显示名。
          });
          created++;
        } catch (e) {
          failed++;
          console.error("创建执行失败", r.bvid, e);
        }
      }
      qc.invalidateQueries({ queryKey: ["executions"] });
      if (created > 0) {
        pushToast(
          "success",
          `已创建 ${created} 个字幕摘要执行${failed ? `，${failed} 个失败` : ""}`,
        );
      } else if (okResults.length === 0) {
        pushToast("error", "所选视频均无字幕");
      } else {
        pushToast("error", "创建执行失败");
      }
      setSelected(new Set());
    } catch (e) {
      pushToast("error", `导入失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setImporting(false);
    }
  };

  if (!uid || uidNum <= 0) {
    return <div className="empty">无效的用户 UID</div>;
  }

  return (
    <>
      <div className="row mb16" style={{ gap: 10, alignItems: "center" }}>
        <BackButton />
        <h1 className="selectable" style={{ margin: 0 }}>{upName} 的投稿</h1>
      </div>

      {/* 工具栏：排序 + 视图 + 全选 */}
      <div className="row mb16" style={{ gap: 12, alignItems: "center", flexWrap: "wrap" }}>
        <div className="row" style={{ gap: 6 }}>
          {(Object.keys(SORT_LABELS) as SortOrder[]).map((o) => (
            <button
              key={o}
              className={`btn sm ${order === o ? "" : "secondary"}`}
              onClick={() => {
                setOrder(o);
                setSelected(new Set());
              }}
            >
              {SORT_LABELS[o]}
            </button>
          ))}
        </div>
        <div className="row" style={{ gap: 6 }}>
          <button
            className={`btn sm ${view === "grid" ? "" : "secondary"}`}
            onClick={() => setView("grid")}
          >
            网格
          </button>
          <button
            className={`btn sm ${view === "list" ? "" : "secondary"}`}
            onClick={() => setView("list")}
          >
            列表
          </button>
        </div>
        <button
          className="btn secondary sm"
          onClick={() =>
            setSelected(allSelected ? new Set() : new Set(videos.map((v) => v.bvid)))
          }
          disabled={videos.length === 0}
        >
          {allSelected ? "取消全选" : "全选"}
        </button>
        <span className="muted" style={{ fontSize: 11 }}>
          共 {total} 个投稿
        </span>
      </div>

      {/* 多选操作栏 */}
      {selected.size > 0 && (
        <div className="selection-bar mb16">
          <span>已选 {selected.size} 项</span>
          <div className="row" style={{ gap: 8 }}>
            <button
              className="btn secondary sm"
              onClick={() => setSelected(new Set())}
              disabled={importing}
            >
              取消选择
            </button>
            <button className="btn sm" onClick={onImport} disabled={importing}>
              {importing ? "导入中…" : "导入字幕工作流"}
            </button>
          </div>
        </div>
      )}

      <QueryState
        isLoading={videosQ.isLoading}
        error={videosQ.error}
        data={videosQ.isLoading ? undefined : videos}
        empty={videos.length === 0}
        emptyText="该用户暂无投稿视频"
      >
        {() => (
          <>
            <div className={view === "grid" ? "bili-video-grid" : "bili-video-list"}>
              {videos.map((v) => {
                const converted = convertedMap.get(sanitizeFn(v.title));
                const cardProps = {
                  key: v.bvid,
                  video: v,
                  view,
                  selected: selected.has(v.bvid),
                  converted: converted?.status === "completed",
                  convertedRunning:
                    converted !== undefined &&
                    (converted.status === "running" ||
                      converted.status === "pending"),
                  onToggle: () => toggleSelect(v.bvid),
                };
                return converted ? (
                  <VideoCard
                    {...cardProps}
                    onOpenExec={() => nav.push(`/execution/${converted.id}`)}
                  />
                ) : (
                  <VideoCard {...cardProps} />
                );
              })}
            </div>
            {hasNextPage && (
              <div ref={sentinelRef} className="load-more">
                {isFetchingNextPage ? "加载中…" : ""}
              </div>
            )}
          </>
        )}
      </QueryState>
    </>
  );
}

/** 单个视频卡片（网格 / 列表两种样式）。 */
function VideoCard(props: {
  video: BiliVideo;
  view: ViewMode;
  selected: boolean;
  converted: boolean;
  convertedRunning: boolean;
  onToggle: () => void;
  onOpenExec?: () => void;
}) {
  const { video: v, view, selected, converted, convertedRunning } = props;
  const dateStr = v.created
    ? new Date(v.created * 1000).toLocaleDateString("zh-CN")
    : "未知";

  return (
    <div
      className={`bili-video-card ${view} ${selected ? "selected" : ""}`}
      onClick={props.onToggle}
    >
      <div className="bili-video-cover">
        <img src={v.pic} alt={v.title} loading="lazy" />
        <span className="bili-video-dur">{v.length}</span>
        {converted && (
          <button
            className="bili-converted-badge"
            title="已转换，点击查看执行"
            onClick={(e) => {
              e.stopPropagation();
              props.onOpenExec?.();
            }}
          >
            ✓ 已转换
          </button>
        )}
        {convertedRunning && (
          <span className="bili-converting-badge">转换中…</span>
        )}
        <span
          className={`bili-check ${selected ? "checked" : ""}`}
          onClick={(e) => {
            e.stopPropagation();
            props.onToggle();
          }}
        >
          {selected ? "✓" : ""}
        </span>
      </div>
      <div className="bili-video-meta">
        <div className="bili-video-title" title={v.title}>
          {v.title}
        </div>
        <div className="muted bili-video-stats">
          <span>▶ {fmtNum(v.play)}</span>
          {v.favorites > 0 && <span>★ {fmtNum(v.favorites)}</span>}
          <span>{dateStr}</span>
        </div>
      </div>
    </div>
  );
}

/** 字幕文件名非法字符（与 main.js 的 sanitizeFn 保持一致）。 */
const BILI_FN_ILLEGAL = /[\\/:*?"<>|\n\r\t]/g;
/** 规范化视频标题为安全的文件名片段（与 main.js 的 sanitizeFn 行为一致）：
 * 非法字符替换为 _，trim，截断 80 字符，空则 "untitled"。
 * 用于与 execution_title 模板里的 `subtitle_path | stem` 对齐做已转换匹配。 */
function sanitizeFn(s: string): string {
  return (s || "").replace(BILI_FN_ILLEGAL, "_").trim().slice(0, 80) || "untitled";
}

function fmtNum(n: number): string {
  if (n >= 10000) return (n / 10000).toFixed(1) + "万";
  return String(n);
}
