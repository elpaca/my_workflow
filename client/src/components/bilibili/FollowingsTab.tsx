/**
 * FollowingsTab.tsx - Bilibili 首页「关注列表」tab。
 *
 * 展示当前登录账号的关注列表（关注了哪些 UP 主），支持：
 *   - 排序：最新关注（order_type=attention，按关注时间倒序）/ 最常访问
 *     （order_type=default，bilibili 综合排序）
 *   - 收藏：每个关注项可加进本地收藏列表（星标）
 *   - 无限滚动分页加载
 *
 * vmid 取登录账号的 DedeUserID（BiliStatus.dedeuserid）。
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useBiliFollowings, useBiliStatus, useToggleFavorite } from "@/api/hooks";
import { useNav } from "@/lib/nav";
import { QueryState } from "@/components/common/QueryState";
import type { BiliFollowing, BiliFavoriteUser } from "@/api/types";

type FollowSort = "attention" | "default";

const SORT_LABELS: Record<FollowSort, string> = {
  attention: "最新关注",
  default: "最常访问",
};

export function FollowingsTab() {
  const nav = useNav();
  const statusQ = useBiliStatus();
  const hasCookie = statusQ.data?.hasCookie ?? false;
  const dedeuserid = statusQ.data?.dedeuserid ?? "";
  const uid = Number(dedeuserid) || 0;
  const favMids = useMemo(
    () => new Set((statusQ.data?.favorites ?? []).map((f) => f.mid)),
    [statusQ.data],
  );

  // 排序方式记忆到 localStorage，下次进入保持。
  const [sort, setSort] = useRememberedSort();

  const q = useBiliFollowings(uid, sort, hasCookie && uid > 0);
  const followings = useMemo(
    () => q.data?.pages.flatMap((p) => p.list) ?? [],
    [q.data],
  );
  const total = q.data?.pages[0]?.total ?? 0;
  const { fetchNextPage, hasNextPage, isFetchingNextPage } = q;
  const sentinelRef = useRef<HTMLDivElement>(null);

  // 滚动到底部自动加载下一页（与 UserVideos 一致的 IntersectionObserver 方案）。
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

  if (statusQ.isLoading) {
    return <div className="empty">加载中…</div>;
  }
  if (!hasCookie) {
    return <div className="empty">请先在设置中登录 bilibili 后查看关注列表。</div>;
  }
  if (hasCookie && uid <= 0) {
    return (
      <div className="empty">
        无法获取账号 UID（DedeUserID 缺失），请重新导入 cookie。
      </div>
    );
  }

  return (
    <>
      {/* 排序 + 计数 */}
      <div className="row mb16" style={{ gap: 6, alignItems: "center", flexWrap: "wrap" }}>
        {(Object.keys(SORT_LABELS) as FollowSort[]).map((s) => (
          <button
            key={s}
            className={`btn sm ${sort === s ? "" : "secondary"}`}
            onClick={() => setSort(s)}
          >
            {SORT_LABELS[s]}
          </button>
        ))}
        <span className="muted" style={{ fontSize: 11, marginLeft: 4 }}>
          共 {total} 个关注
        </span>
      </div>

      <QueryState
        isLoading={q.isLoading}
        error={q.error}
        data={q.isLoading ? undefined : followings}
        empty={followings.length === 0}
        emptyText="暂无关注"
      >
        {() => (
          <>
            <div className="bili-user-grid">
              {followings.map((f) => (
                <FollowingCard
                  key={f.mid}
                  following={f}
                  favorited={favMids.has(f.mid)}
                  onOpen={() => nav.push(`/bili/user/${f.mid}`)}
                />
              ))}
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

/** 关注用户卡片：头像 + 名称 + 签名 + 关注时间 + 星标收藏按钮。 */
function FollowingCard(props: {
  following: BiliFollowing;
  favorited: boolean;
  onOpen: () => void;
}) {
  const toggleMut = useToggleFavorite();
  const { following: f, favorited } = props;
  const favUser: BiliFavoriteUser = {
    mid: f.mid,
    name: f.uname,
    face: f.face,
    sign: f.sign,
  };
  const followDate = f.mtime
    ? new Date(f.mtime * 1000).toLocaleDateString("zh-CN")
    : "";
  // 特别关注由 special 字段标识（attribute=2 仅表示「已普通关注」，并非特别关注）。
  const special = f.special === 1;
  const mutual = f.attribute === 6;

  return (
    <div className="bili-user-card">
      <img
        className="bili-avatar"
        src={f.face}
        alt={f.uname}
        onClick={props.onOpen}
      />
      <div className="bili-user-info" onClick={props.onOpen}>
        <div className="bili-user-name">
          {f.uname}
          {mutual && <span className="bili-relation-badge mutual" title="互相关注">互相关注</span>}
          {special && !mutual && (
            <span className="bili-relation-badge special" title="特别关注">特别关注</span>
          )}
        </div>
        <div className="muted" style={{ fontSize: 11, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {f.sign || "无签名"}
        </div>
        {followDate && (
          <div className="muted" style={{ fontSize: 10 }}>关注于 {followDate}</div>
        )}
      </div>
      <button
        className={`bili-star-btn ${favorited ? "favorited" : ""}`}
        title={favorited ? "已收藏" : "收藏"}
        onClick={() => toggleMut.mutate({ user: favUser, add: !favorited })}
      >
        {favorited ? "★" : "☆"}
      </button>
    </div>
  );
}

const SORT_KEY = "bili.followSort";

/** 排序方式记忆：useState + localStorage 持久化。 */
function useRememberedSort(): [FollowSort, (s: FollowSort) => void] {
  // 初始从 localStorage 读取；非法值回退 default。
  const [sort, setSortState] = useState<FollowSort>(() => {
    const saved = localStorage.getItem(SORT_KEY);
    return saved === "attention" || saved === "default" ? saved : "default";
  });
  const setSort = (s: FollowSort) => {
    setSortState(s);
    try {
      localStorage.setItem(SORT_KEY, s);
    } catch {
      /* 忽略写入失败 */
    }
  };
  return [sort, setSort];
}
