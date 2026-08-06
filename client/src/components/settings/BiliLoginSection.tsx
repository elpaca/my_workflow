/**
 * BiliLoginSection.tsx - Bilibili 登录凭据管理（设置页面内）。
 *
 * 从 Bilibili 主页迁入：cookie 状态展示 + 从 Chrome 导入 / 手动填 / 清除。
 * 凭据变更后失效 bili 相关 query，Bilibili 主页的登录提示随之刷新。
 */
import { useState } from "react";
import {
  useBiliStatus,
  useClearBiliCookie,
  useImportChromeCookie,
} from "@/api/hooks";
import { api } from "@/api/client";
import { useUiStore } from "@/store/ui";

export function BiliLoginSection() {
  const pushToast = useUiStore((s) => s.pushToast);
  const statusQ = useBiliStatus();
  const importMut = useImportChromeCookie();
  const clearMut = useClearBiliCookie();
  const [showManual, setShowManual] = useState(false);
  const [manualText, setManualText] = useState("");

  const hasCookie = statusQ.data?.hasCookie ?? false;
  const dedeuserid = statusQ.data?.dedeuserid ?? "";

  const onImportChrome = async () => {
    const res = await importMut.mutateAsync();
    if (res.ok) pushToast("success", "已从 Chrome 导入 bilibili cookie");
    else pushToast("error", res.error || "导入失败");
  };

  const onClear = async () => {
    await clearMut.mutateAsync();
    pushToast("info", "已清除 cookie");
  };

  const onManualSet = async (cookieStr: string) => {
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
      setManualText("");
    } else pushToast("error", res.error || "保存失败");
  };

  return (
    <div className="card">
      <div className="card-title">Bilibili 登录</div>
      <p className="muted" style={{ fontSize: 12, marginBottom: 14 }}>
        导入或填写 bilibili cookie 凭据，用于搜索 UP 主、下载字幕等功能。
      </p>

      <div className="row between" style={{ flexWrap: "wrap", gap: 8, alignItems: "center" }}>
        <div className="row" style={{ gap: 8, alignItems: "center" }}>
          <span
            className="badge"
            style={{
              background: hasCookie ? "var(--green)" : "var(--bg-elev2)",
              color: hasCookie ? "#fff" : "var(--fg-dim)",
            }}
          >
            {hasCookie ? "● 已登录" : "○ 未登录"}
          </span>
          {hasCookie && dedeuserid && (
            <span className="muted mono" style={{ fontSize: 12 }}>
              UID {dedeuserid}
            </span>
          )}
        </div>
        <div className="row" style={{ gap: 8 }}>
          {!hasCookie && (
            <button
              className="btn sm"
              onClick={onImportChrome}
              disabled={importMut.isPending}
            >
              {importMut.isPending ? "导入中…" : "从 Chrome 获取"}
            </button>
          )}
          {!hasCookie && (
            <button
              className="btn secondary sm"
              onClick={() => setShowManual((v) => !v)}
            >
              {showManual ? "收起手动填写" : "手动填 Cookie"}
            </button>
          )}
          {hasCookie && (
            <button
              className="btn secondary sm"
              onClick={onClear}
              disabled={clearMut.isPending}
            >
              {clearMut.isPending ? "清除中…" : "清除"}
            </button>
          )}
        </div>
      </div>

      {showManual && (
        <div style={{ marginTop: 12 }}>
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
            onClick={() => onManualSet(manualText)}
            disabled={!manualText.trim()}
          >
            保存
          </button>
        </div>
      )}
    </div>
  );
}
