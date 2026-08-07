/**
 * ImportProgressDialog.tsx - 导入字幕工作流的进度对话框。
 *
 * 展示两阶段进度：① 下载字幕 ② 创建执行。
 * 运行中不可关闭（模态阻塞）；完成后显示汇总并允许关闭。
 */
import type { ImportProgress } from "./UserVideos";

export function ImportProgressDialog(props: {
  progress: ImportProgress;
  onClose: () => void;
}) {
  const p = props.progress;
  const running = p.phase !== "done";
  const pct =
    p.total > 0 ? Math.min(100, Math.round((p.current / p.total) * 100)) : 0;
  const phaseLabel =
    p.phase === "download" ? "下载字幕" : p.phase === "create" ? "创建执行" : "完成";

  return (
    <div className="modal-overlay" onClick={running ? undefined : props.onClose}>
      <div className="modal import-progress-modal" onClick={(e) => e.stopPropagation()}>
        <div className="import-progress-title">导入字幕工作流</div>

        {/* 阶段步骤指示 */}
        <div className="import-steps">
          <div
            className={`import-step ${
              p.phase === "download" ? "active" : "done"
            }`}
          >
            <span className="import-step-num">1</span>
            <span>下载字幕</span>
          </div>
          <div
            className={`import-step ${
              p.phase === "create" ? "active" : p.phase === "done" ? "done" : ""
            }`}
          >
            <span className="import-step-num">2</span>
            <span>创建执行</span>
          </div>
        </div>

        {/* 进度条 */}
        <div className="import-bar-track">
          <div className="import-bar-fill" style={{ width: `${pct}%` }} />
        </div>
        <div className="import-bar-text">
          {running ? `${phaseLabel} ${p.current} / ${p.total}` : "全部完成"}
        </div>

        {/* 当前项 */}
        {running && p.detail && (
          <div className="import-bar-detail muted" title={p.detail}>
            {p.detail}
          </div>
        )}

        {/* 完成汇总 */}
        {p.phase === "done" && (
          <div className="import-summary">
            已创建 {p.created} 个执行
            {p.skipped > 0 ? `，${p.skipped} 个无字幕` : ""}
            {p.failed > 0 ? `，${p.failed} 个失败` : ""}
          </div>
        )}

        <div className="row" style={{ justifyContent: "flex-end", marginTop: 16, gap: 8 }}>
          {running ? (
            <span className="muted" style={{ fontSize: 12 }}>请稍候…</span>
          ) : (
            <button className="btn sm" onClick={props.onClose}>
              关闭
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
