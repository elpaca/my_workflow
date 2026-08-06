/**
 * WorkflowDetail.tsx - 工作流详情（查看 / 编辑双模式）。
 *
 * 查看模式：展示 description、默认输入、环节列表（只读卡片）。
 * 编辑模式：工作流属性（name/description/version/execution_title）可编辑、
 *   inputs 可增删改、每个环节点击下拉展开编辑属性（类型、路径、model 等）。
 *   环节的增删不在此支持（涉及脚本 / prompt 文件，交给外部编辑器）。
 *
 * 顶部操作区：「新建执行」「编辑」「用 code 打开」（下拉可切 Finder）。
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useExecutions, useUpdateWorkflow, useWorkflow } from "@/api/hooks";
import { api } from "@/api/client";
import type {
  UpdateWorkflowBody,
  WorkflowDetail,
  WorkflowInputForm,
  WorkflowStageForm,
} from "@/api/types";
import { toStageForm } from "@/api/types";
import { useUiStore } from "@/store/ui";
import { BackButton } from "@/components/common/BackButton";
import { QueryState } from "@/components/common/QueryState";
import { StatusBadge } from "@/components/common/StatusBadge";
import { useNav } from "@/lib/nav";
import { wfDisplayName } from "@/lib/labels";
import { fmtTime } from "@/lib/format";
import { WorkflowInputsEditor } from "./WorkflowInputsEditor";
import { WorkflowStageEditor } from "./WorkflowStageEditor";

/** 编辑表单 state：与服务端 model 对齐，但字段用 string 承载（空串=未设置）。 */
interface WorkflowEditState {
  name: string;
  description: string;
  version: string;
  execution_title: string;
  inputs: WorkflowInputForm[];
  stages: WorkflowStageForm[];
}

function toEditState(wf: WorkflowDetail): WorkflowEditState {
  return {
    name: wf.name,
    description: wf.description ?? "",
    version: wf.version ?? "",
    execution_title: wf.execution_title ?? "",
    inputs: wf.inputs.map((i) => ({
      key: i.key,
      value: i.value ?? "",
      description: i.description ?? "",
    })),
    stages: wf.stages.map(toStageForm),
  };
}

/** 编辑 state -> 提交体：空串转 null（description/version/execution_title），
 * stage 的空串字段转 undefined（不出现在 JSON 里，服务端视为未设置）。 */
function toBody(state: WorkflowEditState): UpdateWorkflowBody {
  const inputs = state.inputs
    .filter((i) => i.key.trim() !== "")
    .map((i) => {
      const v = i.value.trim();
      const d = i.description.trim();
      return {
        key: i.key.trim(),
        ...(v ? { value: v } : {}),
        ...(d ? { description: d } : {}),
      };
    });
  return {
    name: state.name.trim(),
    description: state.description.trim() || null,
    version: state.version.trim() || null,
    execution_title: state.execution_title.trim() || null,
    inputs,
    stages: state.stages.map((s) => ({
      id: s.id,
      name: s.name?.trim() || null,
      type: s.type,
      description: s.description?.trim() || null,
      ...(s.type === "script" && s.script ? { script: s.script } : {}),
      ...(s.type === "bash" && s.run ? { run: s.run } : {}),
      ...(s.type === "agent"
        ? {
            ...(s.prompt ? { prompt: s.prompt } : {}),
            engine: s.engine || "pi",
            ...(s.model ? { model: s.model } : {}),
            ...(s.thinking ? { thinking: s.thinking } : {}),
          }
        : {}),
      ...(s.concurrency != null ? { concurrency: s.concurrency } : {}),
    })),
  };
}

export function WorkflowDetail({ wfId }: { wfId: string }) {
  const { data, isLoading, error } = useWorkflow(wfId);
  const nav = useNav();
  const updateMutation = useUpdateWorkflow();
  const pushToast = useUiStore((s) => s.pushToast);
  const confirm = useUiStore((s) => s.confirm);

  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<WorkflowEditState | null>(null);

  // 退出编辑或 workflow 刷新时同步草稿。进入编辑模式时从最新数据初始化。
  useEffect(() => {
    if (editing && data) {
      setDraft((prev) => prev ?? toEditState(data));
    } else {
      setDraft(null);
    }
  }, [editing, data]);

  // workflow id 变化时强制退出编辑模式。
  useEffect(() => {
    setEditing(false);
  }, [wfId]);

  const startEdit = () => {
    if (!data) return;
    setDraft(toEditState(data));
    setEditing(true);
  };

  const cancelEdit = async () => {
    // 若草稿与原始数据有差异，确认后丢弃。
    if (data && draft && JSON.stringify(toBody(draft)) !== JSON.stringify(toBody(toEditState(data)))) {
      const ok = await confirm("放弃未保存的修改？", true);
      if (!ok) return;
    }
    setEditing(false);
  };

  const save = async () => {
    if (!draft) return;
    try {
      await updateMutation.mutateAsync({ id: wfId, body: toBody(draft) });
      pushToast("success", "工作流已保存");
      setEditing(false);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      pushToast("error", `保存失败：${msg}`);
    }
  };

  const openFinder = async () => {
    if (!data) return;
    const res = await api.openInFinder(data.dir);
    if (!res.ok) pushToast("error", res.error || "无法打开");
  };
  const openVSCode = async () => {
    if (!data) return;
    const res = await api.openInVSCode(data.dir);
    if (!res.ok) pushToast("error", res.error || "无法打开");
  };

  return (
    <QueryState isLoading={isLoading} error={error} data={data}>
      {(wf) => {
        const isSaving = updateMutation.isPending;
        return (
          <>
            <div className="row between mb16">
              <div className="row" style={{ gap: 10, minWidth: 0 }}>
                <BackButton />
                <div style={{ minWidth: 0 }}>
                  <h1 className="selectable" style={{ margin: 0 }}>{wfDisplayName(wf.name, wf.id)}</h1>
                  <div className="muted mono" style={{ fontSize: 12, marginTop: 2 }}>
                    {wf.id}
                  </div>
                </div>
              </div>
              <div className="row" style={{ gap: 8, flexShrink: 0 }}>
                <OpenWithButton onVSCode={openVSCode} onFinder={openFinder} />
                {editing ? (
                  <>
                    <button
                      type="button"
                      className="btn sm secondary"
                      onClick={cancelEdit}
                      disabled={isSaving}
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      className="btn sm"
                      onClick={save}
                      disabled={isSaving}
                    >
                      {isSaving ? "保存中…" : "保存"}
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      className="btn sm secondary"
                      title="编辑工作流配置"
                      onClick={startEdit}
                    >
                      编辑
                    </button>
                    <button
                      type="button"
                      className="wf-new-btn"
                      title="新建执行"
                      onClick={() => nav.push(`/new-execution/${wf.id}`)}
                    >
                      +
                    </button>
                  </>
                )}
              </div>
            </div>

            {editing && draft ? (
              <WorkflowEditForm
                draft={draft}
                onChange={setDraft}
                originalDescription={wf.description}
              />
            ) : (
              <WorkflowReadonlyView wf={wf} />
            )}
          </>
        );
      }}
    </QueryState>
  );
}

/**
 * 「用 code 打开」拆分按钮：主体点击用 VS Code 打开，右侧 caret 下拉可选用
 * Finder 打开。下拉用 Portal 渲染到 body（避免被父容器裁剪），右对齐到按钮组。
 */
function OpenWithButton({
  onVSCode,
  onFinder,
}: {
  onVSCode: () => void;
  onFinder: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  // 菜单用 Portal 渲染到 body（不在 wrapRef 内），需单独记录以便外部点击判断
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      // 点击落在按钮组或菜单内都不关闭（菜单项 onClick 自行处理）
      if (wrapRef.current?.contains(t) || menuRef.current?.contains(t)) return;
      setOpen(false);
    };
    const close = () => setOpen(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onDown, true);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const toggle = () => {
    if (open) {
      setOpen(false);
      return;
    }
    const el = wrapRef.current;
    if (el) setRect(el.getBoundingClientRect());
    setOpen(true);
  };

  // 菜单右对齐到按钮组右侧
  const menuStyle = rect
    ? { right: window.innerWidth - rect.right, top: rect.bottom }
    : null;

  return (
    <div className="split-btn" ref={wrapRef}>
      <button
        type="button"
        className="btn sm secondary"
        title="用 VS Code 打开工作流目录"
        onClick={() => {
          setOpen(false);
          onVSCode();
        }}
      >
        用 code 打开
      </button>
      <button
        type="button"
        className={`btn sm secondary split-btn-caret${open ? " open" : ""}`}
        title="更多打开方式"
        onClick={toggle}
      >
        {"\u25BE"}
      </button>
      {open && menuStyle &&
        createPortal(
          <div className="split-btn-menu" style={menuStyle} role="menu" ref={menuRef}>
            <button
              type="button"
              className="split-btn-item"
              onClick={() => {
                setOpen(false);
                onFinder();
              }}
            >
              用 Finder 打开
            </button>
          </div>,
          document.body,
        )}
    </div>
  );
}

/** 查看模式：description 卡片 + 环节列表。 */
function WorkflowReadonlyView({ wf }: { wf: WorkflowDetail }) {
  return (
    <>
      <div className="card mb16">
        <div className="card-desc">{wf.description || ""}</div>
        {wf.inputs.length > 0 && (
          <div className="mt8" style={{ fontSize: 13 }}>
            <span className="muted">默认输入：</span>
            {wf.inputs.map((i) => (
              <span key={i.key} className="mono" style={{ marginRight: 8 }} title={i.description || undefined}>
                {i.key}
              </span>
            ))}
          </div>
        )}
      </div>
      <h2>环节 ({wf.stages.length})</h2>
      <div className="card">
        <ul className="stage-list">
          {wf.stages.map((s, i) => (
            <li key={s.id} className="stage-item">
              <span className="stage-idx">{i + 1}</span>
              <span className="stage-name">{s.name || s.id}</span>
              {s.name && <span className="stage-id">{s.id}</span>}
              <span className={`stage-type ${s.type}`}>{s.type}</span>
              {s.concurrency != null && (
                <span
                  className="stage-concurrency"
                  title={`同一工作流并行执行时，本环节最多 ${s.concurrency} 个同时运行`}
                >
                  ≤{s.concurrency}
                </span>
              )}
            </li>
          ))}
        </ul>
      </div>
      <WorkflowExecutions wfId={wf.id} />
    </>
  );
}

/**
 * 工作流详情页内的执行记录简表：展示该工作流最近若干执行（简单展示），
 * 点击跳转到该工作流的执行记录列表页（按 workflow_id 筛选）。
 */
function WorkflowExecutions({ wfId }: { wfId: string }) {
  const { data, isLoading, error } = useExecutions({ workflow_id: wfId });
  const nav = useNav();
  const setExecFilter = useUiStore((s) => s.setExecFilter);

  const executions = useMemo(
    () =>
      [...(data?.executions ?? [])].sort((a, b) =>
        b.created_at.localeCompare(a.created_at),
      ),
    [data],
  );
  const recent = executions.slice(0, 5);

  const goToList = () => {
    setExecFilter({ workflow_id: wfId, status: "" });
    nav.push("/executions");
  };

  return (
    <>
      <h2 style={{ marginBottom: 12 }}>执行记录</h2>
      <QueryState
        isLoading={isLoading}
        error={error}
        data={data}
        empty={executions.length === 0}
        emptyText="暂无执行记录"
      >
        {() => (
          <div
            className="card clickable"
            style={{ padding: 0 }}
            onClick={goToList}
            title="查看该工作流的全部执行记录"
          >
            <ul className="wf-exec-list">
              {recent.map((e) => (
                <li key={e.id} className="wf-exec-item">
                  <span className="wf-exec-title">{e.title || e.id}</span>
                  <StatusBadge status={e.status} />
                  <span className="muted wf-exec-time">{fmtTime(e.created_at)}</span>
                </li>
              ))}
              {executions.length > recent.length && (
                <li className="wf-exec-more muted">共 {executions.length} 条，点击查看全部</li>
              )}
            </ul>
          </div>
        )}
      </QueryState>
    </>
  );
}

/** 编辑模式：属性区 + inputs + stages accordion。 */
function WorkflowEditForm({
  draft,
  onChange,
  originalDescription,
}: {
  draft: WorkflowEditState;
  onChange: (next: WorkflowEditState) => void;
  originalDescription: string | null;
}) {
  const set = (patch: Partial<WorkflowEditState>) => onChange({ ...draft, ...patch });

  return (
    <>
      <div className="card mb16">
        <h2 style={{ marginBottom: 12 }}>工作流属性</h2>
        <div className="form-grid">
          <label className="form-field">
            <span>名称</span>
            <input
              type="text"
              value={draft.name}
              onChange={(e) => set({ name: e.target.value })}
            />
          </label>
          <label className="form-field">
            <span>版本</span>
            <input
              type="text"
              value={draft.version}
              placeholder="1.0"
              onChange={(e) => set({ version: e.target.value })}
            />
          </label>
        </div>
        <label className="form-field">
          <span>描述</span>
          <textarea
            value={draft.description}
            placeholder={originalDescription || "工作流说明…"}
            onChange={(e) => set({ description: e.target.value })}
            rows={3}
          />
        </label>
        <label className="form-field">
          <span>
            执行显示名模板 <span className="muted">{"（Jinja ${{ var }}，可选）"}</span>
          </span>
          <input
            type="text"
            value={draft.execution_title}
            placeholder={"${{ up_name }} - ${{ subtitle_path | stem }}"}
            onChange={(e) => set({ execution_title: e.target.value })}
            className="mono"
          />
        </label>
      </div>

      <div className="card mb16">
        <h2 style={{ marginBottom: 12 }}>默认输入</h2>
        <WorkflowInputsEditor
          inputs={draft.inputs}
          onChange={(inputs) => set({ inputs })}
        />
      </div>

      <h2>环节 ({draft.stages.length})</h2>
      <div className="card wf-stages-edit-list">
        {draft.stages.map((s, i) => (
          <WorkflowStageEditor
            key={s.id}
            stage={s}
            index={i}
            onChange={(next) => {
              const stages = draft.stages.map((st, idx) => (idx === i ? next : st));
              set({ stages });
            }}
          />
        ))}
        <div className="muted wf-stages-edit-hint">
          环节的增删需创建 / 删除对应脚本或 prompt 文件，请用「在 VS Code 打开」编辑 workflow.yaml。
        </div>
      </div>
    </>
  );
}
