/**
 * ExecutionsList.tsx - 执行记录列表（带工作流/状态筛选 + 多选删除）。
 *
 * 筛选条件存 Zustand，切换时 React Query 自动按 key 重新请求。
 *
 * 多选交互（仿文件管理器）：
 *   - 复选框：勾选/取消单行；Shift+复选框 = 从锚点行到当前行的范围选择。
 *   - 行体 Ctrl/Cmd+点击：切换单行选中（不跳转）。
 *   - 行体 Shift+点击：从锚点行到当前行的范围选择（不跳转）。
 *   - 行体拖动：按下后划过其它行即"橡皮筋"范围选择（不跳转）。
 *   - 行体普通点击：跳转到执行详情（保留原行为）。
 *   - 表头复选框：全选 / 全不选（部分选中时为 indeterminate）。
 * 删除：批量删除选中的非活跃（running/pending）执行；活跃执行会被跳过并提示。
 *
 * 拖拽 vs 点击的区分：用行 onMouseEnter 检测--按下后划入另一行即判定为拖拽，
 * 同一行内按下并松开（未划入其它行）则视为普通点击跳转。suppressClickRef 抑制
 * 拖拽结束后可能触发的 click（仅"划出又划回原行松开"这种边界情形才会触发 click）。
 */
import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import {
  useDeleteExecution,
  useExecutions,
  useResumeExecution,
  useWorkflows,
} from "@/api/hooks";
import { ApiError } from "@/api/client";
import { isActive } from "@/api/types";
import { QueryState } from "@/components/common/QueryState";
import { StatusBadge } from "@/components/common/StatusBadge";
import { BackButton } from "@/components/common/BackButton";
import { fmtTime } from "@/lib/format";
import { useNav } from "@/lib/nav";
import { STATUS_LABELS, wfDisplayName } from "@/lib/labels";
import { useUiStore } from "@/store/ui";

export function ExecutionsList() {
  const filter = useUiStore((s) => s.execFilter);
  const setFilter = useUiStore((s) => s.setExecFilter);
  const pushToast = useUiStore((s) => s.pushToast);
  const confirm = useUiStore((s) => s.confirm);
  const nav = useNav();

  const execParams: { workflow_id?: string; status?: string } = {};
  if (filter.workflow_id) execParams.workflow_id = filter.workflow_id;
  if (filter.status) execParams.status = filter.status;
  const execQ = useExecutions(execParams, { pollWhenActive: 3000 });
  const wfQ = useWorkflows();
  const deleteMut = useDeleteExecution();
  const resumeMut = useResumeExecution();

  const executions = useMemo(() => execQ.data?.executions ?? [], [execQ.data]);
  const ids = useMemo(() => executions.map((e) => e.id), [executions]);
  const idSet = useMemo(() => new Set(ids), [ids]);
  const execMap = useMemo(
    () => new Map(executions.map((e) => [e.id, e] as const)),
    [executions],
  );

  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [deleting, setDeleting] = useState(false);
  const [resuming, setResuming] = useState(false);
  // shift/范围选择的锚点行 id；拖拽起始行也作为锚点。
  const anchorIdRef = useRef<string | null>(null);
  // 拖拽进行中抑制随后的 click 跳转（仅同一行内回拖释放会触发 click）。
  const suppressClickRef = useRef(false);
  // 当前拖拽起始 index；null 表示未在拖拽。
  const dragRef = useRef<number | null>(null);
  const allCheckRef = useRef<HTMLInputElement>(null);

  // 列表刷新后清掉已不存在的选中项（如删除后）；同时清失效的锚点。
  useEffect(() => {
    setSelected((prev) => {
      if (prev.size === 0) return prev;
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (idSet.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
    const a = anchorIdRef.current;
    if (a && !idSet.has(a)) anchorIdRef.current = null;
  }, [idSet]);

  // 文档级 mouseup：无论在哪里松手都结束拖拽。
  useEffect(() => {
    const onUp = () => {
      dragRef.current = null;
    };
    document.addEventListener("mouseup", onUp);
    return () => document.removeEventListener("mouseup", onUp);
  }, []);

  const allSelected =
    executions.length > 0 && executions.every((e) => selected.has(e.id));
  const someSelected = executions.some((e) => selected.has(e.id));

  // 表头复选框 indeterminate 态（只能在 DOM 上设置，无对应属性）。
  useEffect(() => {
    const el = allCheckRef.current;
    if (el) el.indeterminate = someSelected && !allSelected;
  }, [someSelected, allSelected]);

  const activeSelected = useMemo(
    () =>
      [...selected].filter((id) => {
        const e = execMap.get(id);
        return e ? isActive(e.status) : false;
      }).length,
    [selected, execMap],
  );

  // 选中项是否全部为失败执行（failed）--满足时才显示"继续"按钮。
  // cancelled 不算"失败"（与状态文案一致：failed=失败，cancelled=已取消）。
  const allFailed =
    selected.size > 0 &&
    [...selected].every((id) => execMap.get(id)?.status === "failed");

  // [lo, hi] 闭区间 → Set
  const rangeSet = (a: number, b: number): Set<string> => {
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    const next = new Set<string>();
    for (let i = lo; i <= hi; i++) {
      const id = ids[i];
      if (id) next.add(id);
    }
    return next;
  };

  // ---- 行体事件 ----

  const onRowMouseDown = (index: number, e: MouseEvent) => {
    if (e.button !== 0) return;
    suppressClickRef.current = false;
    // 仅无修饰键的左键按下启动拖拽；Shift/Ctrl 交给 click 处理。
    if (!e.shiftKey && !e.ctrlKey && !e.metaKey) {
      dragRef.current = index;
      anchorIdRef.current = ids[index] ?? null;
    }
  };

  const onRowMouseEnter = (index: number) => {
    const start = dragRef.current;
    if (start == null) return;
    // 划入另一行即视为拖拽，抑制随后的 click 跳转。
    suppressClickRef.current = true;
    setSelected(rangeSet(start, index));
  };

  const onRowClick = (id: string, index: number, e: MouseEvent) => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    if (e.shiftKey) {
      const anchor = anchorIdRef.current;
      if (anchor == null) {
        setSelected(new Set([id]));
        anchorIdRef.current = id;
      } else {
        setSelected(rangeSet(ids.indexOf(anchor), index));
      }
      return;
    }
    if (e.ctrlKey || e.metaKey) {
      setSelected((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
      anchorIdRef.current = id;
      return;
    }
    nav.push(`/execution/${id}`);
  };

  // ---- 复选框事件（与行体独立，阻止冒泡以免触发拖拽/跳转）----

  const onCheckClick = (id: string, index: number, e: MouseEvent) => {
    e.stopPropagation();
    if (e.shiftKey) {
      const anchor = anchorIdRef.current;
      if (anchor == null) setSelected(new Set([id]));
      else setSelected(rangeSet(ids.indexOf(anchor), index));
      return;
    }
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    anchorIdRef.current = id;
  };

  const onToggleAll = () => {
    if (executions.length > 0 && allSelected) setSelected(new Set());
    else setSelected(new Set(ids));
  };

  const onDelete = async () => {
    const all = [...selected];
    const deletable = all.filter((id) => {
      const e = execMap.get(id);
      return e ? !isActive(e.status) : false;
    });
    const skipped = all.length - deletable.length;
    if (deletable.length === 0) {
      pushToast("error", "选中的执行均处于运行/等待状态，无法删除");
      return;
    }
    const msg =
      skipped > 0
        ? `确认删除 ${deletable.length} 项执行记录？其中 ${skipped} 项运行/等待中将被跳过。此操作不可恢复。`
        : `确认删除 ${deletable.length} 项执行记录？此操作不可恢复。`;
    if (!(await confirm(msg, true))) return;
    setDeleting(true);
    try {
      const results = await Promise.allSettled(
        deletable.map((id) => deleteMut.mutateAsync(id)),
      );
      const ok = results.filter((r) => r.status === "fulfilled").length;
      const fail = results.length - ok;
      if (fail === 0) pushToast("success", `已删除 ${ok} 项`);
      else pushToast("error", `成功删除 ${ok} 项，${fail} 项失败`);
      setSelected(new Set());
    } catch (e) {
      pushToast("error", `删除失败：${e instanceof ApiError ? e.message : String(e)}`);
    } finally {
      setDeleting(false);
    }
  };

  // 继续失败的执行：对每个选中执行，找到第一个 failed/cancelled 环节，
  // 从该环节重跑（复用原工作目录，保留已完成环节的上下文与产物）。
  // 与详情页"重跑"行为一致，只是批量执行并自动定位失败环节。
  const onResume = async () => {
    const targets = [...selected]
      .map((id) => {
        const e = execMap.get(id);
        if (!e) return null;
        const failedStage = e.stages.find(
          (s) => s.status === "failed" || s.status === "cancelled",
        );
        if (!failedStage) return null;
        return { id, fromStage: failedStage.id };
      })
      .filter((x): x is { id: string; fromStage: string } => x !== null);

    if (targets.length === 0) {
      pushToast("error", "未能确定失败环节，无法继续");
      return;
    }
    const msg = `确认继续 ${targets.length} 项失败执行？将从各自的失败环节重新运行（复用原工作目录，保留已完成环节的上下文与产物）。`;
    if (!(await confirm(msg, true))) return;
    setResuming(true);
    try {
      const results = await Promise.allSettled(
        targets.map((t) =>
          resumeMut.mutateAsync({ execId: t.id, fromStage: t.fromStage }),
        ),
      );
      const ok = results.filter((r) => r.status === "fulfilled").length;
      const fail = results.length - ok;
      if (fail === 0) pushToast("success", `已继续 ${ok} 项`);
      else pushToast("error", `成功继续 ${ok} 项，${fail} 项失败`);
      setSelected(new Set());
    } catch (e) {
      pushToast("error", `继续失败：${e instanceof ApiError ? e.message : String(e)}`);
    } finally {
      setResuming(false);
    }
  };

  return (
    <>
      <div className="row mb16" style={{ gap: 10, alignItems: "center" }}>
        <BackButton />
        <h1 style={{ margin: 0 }}>执行记录</h1>
      </div>
      <div className="row mb16" style={{ gap: 12 }}>
        <select
          value={filter.workflow_id}
          onChange={(e) => setFilter({ workflow_id: e.target.value })}
          style={{ width: "auto" }}
        >
          <option value="">全部工作流</option>
          {wfQ.data?.workflows.map((w) => (
            <option key={w.id} value={w.id}>
              {wfDisplayName(w.name, w.id)} · {w.id}
            </option>
          ))}
        </select>
        <select
          value={filter.status}
          onChange={(e) => setFilter({ status: e.target.value })}
          style={{ width: "auto" }}
        >
          <option value="">全部状态</option>
          {Object.entries(STATUS_LABELS).map(([s, label]) => (
            <option key={s} value={s}>
              {label}
            </option>
          ))}
        </select>
        <span className="muted" style={{ fontSize: 11, marginLeft: "auto" }}>
          拖动 / Shift / ⌘ 多选
        </span>
      </div>

      {selected.size > 0 && (
        <div className="selection-bar mb16">
          <span>
            已选 {selected.size} 项
            {activeSelected > 0 && (
              <span className="muted">（{activeSelected} 项运行/等待中，将跳过）</span>
            )}
          </span>
          <div className="row" style={{ gap: 8 }}>
            <button
              className="btn secondary sm"
              onClick={() => setSelected(new Set())}
              disabled={deleting || resuming}
            >
              取消选择
            </button>
            {allFailed && (
              <button
                className="btn sm"
                onClick={onResume}
                disabled={resuming || deleting}
              >
                {resuming ? "继续中…" : "继续"}
              </button>
            )}
            <button
              className="btn danger sm"
              onClick={onDelete}
              disabled={deleting || resuming}
            >
              {deleting ? "删除中…" : `删除 (${selected.size})`}
            </button>
          </div>
        </div>
      )}

      <QueryState
        isLoading={execQ.isLoading}
        error={execQ.error}
        data={execQ.data}
        empty={executions.length === 0}
        emptyText="暂无执行记录"
      >
        {() => (
          <div className="card" style={{ padding: 0 }}>
            <table className="exec-table">
              <thead>
                <tr>
                  <th className="col-check">
                    <input
                      ref={allCheckRef}
                      type="checkbox"
                      checked={allSelected}
                      onChange={onToggleAll}
                      aria-label="全选"
                    />
                  </th>
                  <th>显示名</th>
                  <th>工作流</th>
                  <th>状态</th>
                  <th>创建时间</th>
                </tr>
              </thead>
              <tbody>
                {executions.map((e, idx) => {
                  const isSel = selected.has(e.id);
                  return (
                    <tr
                      key={e.id}
                      className={`clickable${isSel ? " selected" : ""}`}
                      onMouseDown={(ev) => onRowMouseDown(idx, ev)}
                      onMouseEnter={() => onRowMouseEnter(idx)}
                      onClick={(ev) => onRowClick(e.id, idx, ev)}
                    >
                      <td className="col-check">
                        <input
                          type="checkbox"
                          checked={isSel}
                          onMouseDown={(ev) => ev.stopPropagation()}
                          onClick={(ev) => onCheckClick(e.id, idx, ev)}
                          aria-label={`选择 ${e.title || e.id}`}
                        />
                      </td>
                      <td style={{ maxWidth: 360, overflow: "hidden" }}>
                        {/* 显示名优先 title（工作流配置的 execution_title 模板渲染结果），
                            无则回退执行 id；有 title 时另起一行小字显示 id 供定位。 */}
                        <div
                          style={{
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {e.title || e.id}
                        </div>
                        {e.title && (
                          <div className="muted mono" style={{ fontSize: 11 }}>
                            {e.id}
                          </div>
                        )}
                      </td>
                      <td>
                        <div>{wfDisplayName(e.workflow_name, e.workflow_id)}</div>
                        <div className="muted mono" style={{ fontSize: 11 }}>
                          {e.workflow_id}
                        </div>
                      </td>
                      <td>
                        <StatusBadge status={e.status} />
                      </td>
                      <td className="muted">{fmtTime(e.created_at)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </QueryState>
    </>
  );
}
