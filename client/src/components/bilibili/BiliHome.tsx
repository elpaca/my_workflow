/**
 * BiliHome.tsx - Bilibili 主页。
 *
 * 三行布局：
 *   1. cookie 状态条（从 Chrome 导入 / 手动填 / 清除）
 *   2. 搜索框（用户名 / uid）
 *   3. 收藏 UP 主列表（头像 + 用户名，点击进投稿）
 *
 * 搜索结果以浮层 / 内联列表展示，每项可收藏（星标）。
 */
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  useBiliStatus,
  useClearBiliCookie,
  useImportChromeCookie,
  useToggleFavorite,
} from "@/api/hooks";
import { api } from "@/api/client";
import { useUiStore } from "@/store/ui";
import type { BiliFavoriteUser, BiliSearchedUser } from "@/api/types";

export function BiliHome() {
  const navigate = useNavigate();
  const pushToast = useUiStore((s) => s.pushToast);
  const statusQ = useBiliStatus();
  const importMut = useImportChromeCookie();
  const clearMut = useClearBiliCookie();

  const [keyword, setKeyword] = useState("");
  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState<BiliSearchedUser[]>([]);
  const [showManual, setShowManual] = useState(false);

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

  const onImportChrome = async () => {
    const res = await importMut.mutateAsync();
    if (res.ok) pushToast("success", "已从 Chrome 导入 bilibili cookie");
    else pushToast("error", res.error || "导入失败");
  };

  const onClear = async () => {
    await clearMut.mutateAsync();
    pushToast("info", "已清除 cookie");
  };

  return (
    <>
      <h1>Bilibili</h1>

      {/* 第 1 行：cookie 状态 */}
      <CookieBar
        hasCookie={statusQ.data?.hasCookie ?? false}
        source={statusQ.data?.source ?? "none"}
        sessdataPreview={statusQ.data?.sessdataPreview ?? ""}
        dedeuserid={statusQ.data?.dedeuserid ?? ""}
        importing={importMut.isPending}
        onImportChrome={onImportChrome}
        onShowManual={() => setShowManual((v) => !v)}
        onClear={onClear}
        showManual={showManual}
        onManualSet={async (cookieStr) => {
          // 解析整段 cookie 字符串 -> 对象
          const obj: Record<string, string> = {};
          for (const part of cookieStr.split(/[;,]/)) {
            const idx = part.indexOf("=");
            if (idx < 0) continue;
            const k = part.slice(0, idx).trim();
            const v = part.slice(idx + 1).trim();
            if (k && v) obj[k] = v;
          }
          const res = await api.bili.setCookie(obj);
          if (res.ok) {
            pushToast("success", "cookie 已保存");
            setShowManual(false);
          } else pushToast("error", res.error || "保存失败");
        }}
      />

      {/* 第 2 行：搜索框 */}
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
                onOpen={() => navigate(`/bili/user/${u.mid}`)}
              />
            ))}
          </div>
        </div>
      )}

      {/* 第 3 行：收藏列表 */}
      <div className="form-group">
        <label>收藏的 UP 主</label>
        {favorites.length === 0 ? (
          <div className="empty">暂无收藏。搜索 UP 主后点击星标收藏。</div>
        ) : (
          <div className="bili-user-grid">
            {favorites.map((u) => (
              <FavUserCard
                key={u.mid}
                user={u}
                onOpen={() => navigate(`/bili/user/${u.mid}`)}
              />
            ))}
          </div>
        )}
      </div>
    </>
  );
}

/** cookie 状态条。 */
function CookieBar(props: {
  hasCookie: boolean;
  source: string;
  sessdataPreview: string;
  dedeuserid: string;
  importing: boolean;
  showManual: boolean;
  onImportChrome: () => void;
  onShowManual: () => void;
  onClear: () => void;
  onManualSet: (cookieStr: string) => void;
}) {
  const [manualText, setManualText] = useState("");
  return (
    <div className="card bili-cookie-bar">
      <div className="row between" style={{ flexWrap: "wrap", gap: 8 }}>
        <div className="row" style={{ gap: 8, alignItems: "center" }}>
          <span
            className="badge"
            style={{
              background: props.hasCookie
                ? "var(--green)"
                : "var(--bg-elev2)",
              color: props.hasCookie ? "#fff" : "var(--fg-dim)",
            }}
          >
            {props.hasCookie ? "● 已登录" : "○ 未登录"}
          </span>
          {props.hasCookie && (
            <span className="muted mono" style={{ fontSize: 12 }}>
              {props.source === "chrome" ? "Chrome 导入" : "手动"}
              {props.dedeuserid && ` · UID ${props.dedeuserid}`}
              {` · SESSDATA ${props.sessdataPreview}`}
            </span>
          )}
        </div>
        <div className="row" style={{ gap: 8 }}>
          <button
            className="btn sm"
            onClick={props.onImportChrome}
            disabled={props.importing}
          >
            {props.importing ? "导入中…" : "从 Chrome 获取"}
          </button>
          <button
            className="btn secondary sm"
            onClick={props.onShowManual}
          >
            {props.showManual ? "收起手动填写" : "手动填 Cookie"}
          </button>
          {props.hasCookie && (
            <button className="btn secondary sm" onClick={props.onClear}>
              清除
            </button>
          )}
        </div>
      </div>
      {props.showManual && (
        <div style={{ marginTop: 10 }}>
          <textarea
            className="bili-cookie-textarea"
            placeholder="粘贴浏览器 cookie 字符串（含 SESSDATA=...; bili_jct=...; DedeUserID=... 等）"
            value={manualText}
            onChange={(e) => setManualText(e.target.value)}
            rows={3}
          />
          <button
            className="btn sm"
            style={{ marginTop: 6 }}
            onClick={() => {
              props.onManualSet(manualText);
              setManualText("");
            }}
            disabled={!manualText.trim()}
          >
            保存
          </button>
        </div>
      )}
    </div>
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
