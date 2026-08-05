/**
 * FileBrowser.tsx - work/ 文件浏览（列表 + 内容查看）。
 */
import { useState } from "react";
import { useFileContent, useFiles } from "@/api/hooks";
import { QueryState } from "@/components/common/QueryState";

export function FileBrowser({ execId }: { execId: string }) {
  const filesQ = useFiles(execId);
  const [selected, setSelected] = useState<string | null>(null);
  const contentQ = useFileContent(execId, selected);

  return (
    <QueryState
      isLoading={filesQ.isLoading}
      error={filesQ.error}
      data={filesQ.data}
      empty={filesQ.data?.files.length === 0}
      emptyText="工作目录为空"
    >
      {({ files }) => (
        <div className="file-browser">
          <div className="file-list">
            <div className="muted mb8">work/ 文件</div>
            {files.map((f) => (
              <div
                key={f}
                className="card clickable"
                style={{
                  padding: "8px 12px",
                  marginBottom: 6,
                  borderColor: selected === f ? "var(--accent)" : undefined,
                }}
                onClick={() => setSelected(f)}
              >
                <span className="mono">{f}</span>
              </div>
            ))}
          </div>
          <div className="file-content">
            {selected === null ? (
              <div className="muted">选择一个文件查看内容</div>
            ) : contentQ.isLoading ? (
              <div className="empty">加载中…</div>
            ) : contentQ.error ? (
              <div className="error-banner">
                {contentQ.error instanceof Error
                  ? contentQ.error.message
                  : String(contentQ.error)}
              </div>
            ) : (
              <>
                <div className="muted mb8 mono">{selected}</div>
                <FileCode content={contentQ.data?.content ?? ""} />
              </>
            )}
          </div>
        </div>
      )}
    </QueryState>
  );
}

/**
 * FileCode - 文件内容渲染（带行号）。
 *
 * 行号 + 代码用 flex 行布局：每行一个行号格子（右对齐、等宽、不可选中）
 * + 代码格子（自动换行）。换行时行号停在逻辑行顶部，与编辑器软换行一致。
 * 行号列宽按总行数位数自适应（等宽字体下用 ch 单位），保证各行对齐。
 */
function FileCode({ content }: { content: string }) {
  const lines = content.split(/\r?\n/);
  // 以换行结尾时去掉 split 产生的末尾空串，避免多出一个空行号
  if (
    lines.length > 1 &&
    lines[lines.length - 1] === "" &&
    content.endsWith("\n")
  ) {
    lines.pop();
  }
  const digits = Math.max(1, String(lines.length).length);
  return (
    <div className="file-code-view">
      {lines.map((line, i) => (
        <div className="file-code-line" key={i}>
          <span
            className="file-code-num"
            style={{ width: `calc(${digits}ch + 20px)` }}
          >
            {i + 1}
          </span>
          <span className="file-code-text">
            {line === "" ? "\u00A0" : line}
          </span>
        </div>
      ))}
    </div>
  );
}
