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
                <pre className="file-content-pre">{contentQ.data?.content ?? ""}</pre>
              </>
            )}
          </div>
        </div>
      )}
    </QueryState>
  );
}
