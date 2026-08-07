/**
 * BiliHome.tsx - Bilibili 主页。
 *
 * 两行布局：
 *   1. 未登录提示条（带「去设置」按钮，跳转设置页配置 cookie）
 *   2. 搜索框（用户名 / uid）
 *   3. tab 切换：收藏 UP 主列表 / 关注列表（记忆上次打开的 tab）
 *
 * cookie 登录管理已迁至设置页面（BiliLoginSection）。未登录时本页提示去设置。
 * 搜索结果以浮层 / 内联列表展示，每项可收藏（星标）。
 */
import { useEffect, useState } from "react";
import {
  useBiliStatus,
  useToggleFavorite,
} from "@/api/hooks";
import { api } from "@/api/client";
import { useNav } from "@/lib/nav";
import { useUiStore } from "@/store/ui";
import { FollowingsTab } from "./FollowingsTab";
import type { BiliFavoriteUser, BiliSearchedUser } from "@/api/types";

type HomeTab = "favorites" | "followings";

const TAB_KEY = "bili.homeTab";

export function BiliHome() {
  const nav = useNav();
  const pushToast = useUiStore((s) => s.pushToast);
  const statusQ = useBiliStatus();

  const [keyword, setKeyword] = useState("");
  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState<BiliSearchedUser[]>([]);
  // 记忆上次打开的 tab（localStorage 持久化）
  const [tab, setTab] = useState<HomeTab>(() =>
    localStorage.getItem(TAB_KEY) === "followings" ? "followings" : "favorites",
  );
  useEffect(() => {
    try {
      localStorage.setItem(TAB_KEY, tab);
    } catch {
      /* 忽略写入失败 */
    }
  }, [tab]);

  const hasCookie = statusQ.data?.hasCookie ?? false;
  const favorites = statusQ.data?.favorites ?? [];
  const favMids = new Set(favorites.map((f) => f.mid));

  const onSearch = async () => {
    const kw = keyword.trim();
    if (!kw) return;
    setSearching(true);
    setResults([]);
    try {
      const res = await api.bili.searchUsers(kw);
      if (res.ok) setResults(res.users);
      else pushToast("error", res.error || "搜索失败");
    } catch (e) {
      pushToast("error", String(e));
    } finally {
      setSearching(false);
    }
  };

  return (
    <>
      <h1>Bilibili</h1>

      {/* 未登录提示：跳转设置页配置 cookie */}
      {!hasCookie && (
        <div className="card bili-login-prompt" style={{ marginBottom: 16 }}>
          <div className="row between" style={{ alignItems: "center", gap: 12, flexWrap: "wrap" }}>
            <span>未登录 bilibili，请先在设置中配置登录凭据后再搜索 / 下载字幕。</span>
            <button className="btn sm" onClick={() => nav.push("/settings")}>
              去设置
            </button>
          </div>
        </div>
      )}

      {/* 搜索框 */}
      <div className="form-group">
        <label>搜索 UP 主（用户名或 UID）</label>
        <div className="row" style={{ gap: 8 }}>
          <input
            type="text"
            className="bili-search-input"
            placeholder="输入用户名或 UID…"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") onSearch();
            }}
          />
          <button
            className="btn"
            onClick={onSearch}
            disabled={searching || !keyword.trim()}
          >
            {searching ? "搜索中…" : "搜索"}
          </button>
        </div>
      </div>

      {/* 搜索结果 */}
      {results.length > 0 && (
        <div className="card" style={{ padding: 12 }}>
          <div className="row between mb8">
            <span className="muted" style={{ fontSize: 12 }}>
              搜索结果（{results.length}）
            </span>
            <button
              className="btn secondary sm"
              onClick={() => setResults([])}
            >
              收起
            </button>
          </div>
          <div className="bili-user-grid">
            {results.map((u) => (
              <SearchUserCard
                key={u.mid}
                user={u}
                favorited={favMids.has(u.mid)}
                onOpen={() => nav.push(`/bili/user/${u.mid}`)}
              />
            ))}
          </div>
        </div>
      )}

      {/* tab 切换：收藏 / 关注 */}
      <div className="bili-tab-bar mb16">
        <button
          className={`bili-tab ${tab === "favorites" ? "active" : ""}`}
          onClick={() => setTab("favorites")}
        >
          收藏的 UP 主{favorites.length > 0 ? `（${favorites.length}）` : ""}
        </button>
        <button
          className={`bili-tab ${tab === "followings" ? "active" : ""}`}
          onClick={() => setTab("followings")}
        >
          关注列表
        </button>
      </div>

      {tab === "followings" ? (
        <FollowingsTab />
      ) : (
        /* 收藏列表 */
        <div className="form-group">
          {favorites.length === 0 ? (
            <div className="empty">暂无收藏。搜索 UP 主后点击星标收藏。</div>
          ) : (
            <div className="bili-user-grid">
              {favorites.map((u) => (
                <FavUserCard
                  key={u.mid}
                  user={u}
                  onOpen={() => nav.push(`/bili/user/${u.mid}`)}
                />
              ))}
            </div>
          )}
        </div>
      )}
    </>
  );
}

/** 搜索结果用户卡片（带星标收藏按钮）。 */
function SearchUserCard(props: {
  user: BiliSearchedUser;
  favorited: boolean;
  onOpen: () => void;
}) {
  const toggleMut = useToggleFavorite();
  const favUser: BiliFavoriteUser = {
    mid: props.user.mid,
    name: props.user.uname,
    face: props.user.upic,
    sign: props.user.usign,
  };
  return (
    <div className="bili-user-card">
      <img
        className="bili-avatar"
        src={props.user.upic}
        alt={props.user.uname}
        onClick={props.onOpen}
      />
      <div className="bili-user-info" onClick={props.onOpen}>
        <div className="bili-user-name">{props.user.uname}</div>
        <div className="muted" style={{ fontSize: 11 }}>
          粉丝 {fmtNum(props.user.fans)} · 视频 {fmtNum(props.user.videos)} · Lv{props.user.level}
        </div>
      </div>
      <button
        className="bili-star-btn"
        title={props.favorited ? "取消收藏" : "收藏"}
        onClick={() =>
          toggleMut.mutate({ user: favUser, add: !props.favorited })
        }
      >
        {props.favorited ? "★" : "☆"}
      </button>
    </div>
  );
}

/** 收藏用户卡片。 */
function FavUserCard(props: { user: BiliFavoriteUser; onOpen: () => void }) {
  const toggleMut = useToggleFavorite();
  return (
    <div className="bili-user-card">
      <img
        className="bili-avatar"
        src={props.user.face}
        alt={props.user.name}
        onClick={props.onOpen}
      />
      <div className="bili-user-info" onClick={props.onOpen}>
        <div className="bili-user-name">{props.user.name}</div>
        <div className="muted" style={{ fontSize: 11, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {props.user.sign || "无签名"}
        </div>
      </div>
      <button
        className="bili-star-btn favorited"
        title="取消收藏"
        onClick={() => toggleMut.mutate({ user: props.user, add: false })}
      >
        ★
      </button>
    </div>
  );
}

function fmtNum(n: number): string {
  if (n >= 10000) return (n / 10000).toFixed(1) + "万";
  return String(n);
}
