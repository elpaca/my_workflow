/**
 * ContextViewer.tsx - 上下文（context.json）查看，以只读表格形式展示。
 *
 * context.json 是扁平 key-value 字典。这里把每个键渲染成一行（键 / 值），
 * 值若是标量则直接展示，若是对象/数组则以格式化 JSON 展示。
 */
import { useContext } from "@/api/hooks";
import { QueryState } from "@/components/common/QueryState";

function isScalar(v: unknown): boolean {
  return v === null || typeof v === "string" || typeof v === "number" || typeof v === "boolean";
}

function formatValue(v: unknown): string {
  if (isScalar(v)) return String(v);
  return JSON.stringify(v, null, 2);
}

export function ContextViewer({ execId }: { execId: string }) {
  const { data, isLoading, error } = useContext(execId);
  return (
    <QueryState isLoading={isLoading} error={error} data={data}>
      {(ctx) => {
        const entries = Object.entries(ctx ?? {});
        if (entries.length === 0) {
          return <div className="empty">（暂无上下文）</div>;
        }
        return (
          <div className="context-table-wrap">
            <table className="context-table">
              <thead>
                <tr>
                  <th>键</th>
                  <th>值</th>
                </tr>
              </thead>
              <tbody>
                {entries.map(([key, value]) => (
                  <tr key={key}>
                    <td className="mono">{key}</td>
                    <td>
                      {isScalar(value) ? (
                        <span className="mono">{formatValue(value)}</span>
                      ) : (
                        <pre className="context-pre">{formatValue(value)}</pre>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      }}
    </QueryState>
  );
}