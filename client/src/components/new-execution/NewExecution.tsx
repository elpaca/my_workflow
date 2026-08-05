/**
 * NewExecution.tsx - 新建执行表单。
 *
 * 工作流选择 / 标题 / 输入 KV / 环节范围。提交后跳转到执行详情。
 * 工作流切换时，stage range 重置（避免引用已不存在的 stage id）。
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useCreateExecution, useWorkflows, useWorkflow } from "@/api/hooks";
import { ApiError } from "@/api/client";
import { KvEditor, type KvRow } from "./KvEditor";
import { StagePicker } from "./StagePicker";
import { useUiStore } from "@/store/ui";
import { wfDisplayName } from "@/lib/labels";
import type { CreateExecutionBody } from "@/api/types";

export function NewExecution({ preselectWf }: { preselectWf: string | null }) {
  const navigate = useNavigate();
  const pushToast = useUiStore((s) => s.pushToast);
  const { data: wfListData, isLoading, error } = useWorkflows();
  const workflows = useMemo(
    () => wfListData?.workflows ?? [],
    [wfListData],
  );

  const [selectedWf, setSelectedWf] = useState<string>("");
  const [title, setTitle] = useState("");
  // 输入 KV 行。按所选 workflow 的默认 inputs 预填 key（避免用户手写），
  // 仍可自由增删改。kvWfRef 记录“已为哪个 workflow 预填过”，避免
  // detail refetch 覆盖用户后续编辑。
  const [kvRows, setKvRows] = useState<KvRow[]>([]);
  const kvWfRef = useRef<string | null>(null);
  const [stageRange, setStageRange] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);

  // 初始化选中工作流：优先 preselect，否则第一个
  useEffect(() => {
    if (selectedWf) return;
    if (preselectWf) setSelectedWf(preselectWf);
    else if (workflows.length) setSelectedWf(workflows[0]!.id);
  }, [preselectWf, workflows, selectedWf]);

  const wfDetailQ = useWorkflow(selectedWf || null);
  const stages = wfDetailQ.data?.stages ?? [];

  // 切换工作流时清空 stage range，并重置 KV 预填记账（下面 effect 会按
  // 新 workflow 的默认 inputs 重新预填）。
  useEffect(() => {
    setStageRange([]);
    kvWfRef.current = null;
  }, [selectedWf]);

  // 按所选 workflow 的默认 inputs 预填 KV 行（仅在切换到新 workflow 且其
  // detail 已加载时执行一次，不覆盖用户后续编辑）。
  useEffect(() => {
    if (!selectedWf) return;
    if (kvWfRef.current === selectedWf) return;
    const detail = wfDetailQ.data;
    if (!detail) return; // 等待 detail 加载
    const inputs = detail.inputs ?? [];
    setKvRows(
      inputs.length
        ? inputs.map((i) => ({ key: i.key, value: i.value ?? "" }))
        : [{ key: "", value: "" }],
    );
    // 默认全选所有环节（卡片式选择器的初始状态）。
    setStageRange(detail.stages.map((s) => s.id));
    kvWfRef.current = selectedWf;
  }, [selectedWf, wfDetailQ.data]);

  const createMut = useCreateExecution();

  const onSubmit = async () => {
    const inputs: Record<string, string> = {};
    for (const r of kvRows) {
      const k = r.key.trim();
      if (k) inputs[k] = r.value.trim();
    }
    setSubmitting(true);
    try {
      const body: CreateExecutionBody = {
        workflow: selectedWf,
        inputs,
      };
      if (stageRange.length) body.stage_range = stageRange;
      const trimmedTitle = title.trim();
      if (trimmedTitle) body.title = trimmedTitle;
      const state = await createMut.mutateAsync(body);
      navigate(`/execution/${state.id}`);
    } catch (e) {
      const msg = e instanceof ApiError ? e.message : String(e);
      pushToast("error", `创建失败：${msg}`);
    } finally {
      setSubmitting(false);
    }
  };

  if (isLoading) {
    return (
      <>
        <h1>新建执行</h1>
        <div className="empty">加载中…</div>
      </>
    );
  }
  if (error) {
    const msg = error instanceof Error ? error.message : String(error);
    return (
      <>
        <h1>新建执行</h1>
        <div className="error-banner">{msg}</div>
      </>
    );
  }
  if (!workflows.length) {
    return (
      <>
        <h1>新建执行</h1>
        <div className="error-banner">暂无可用工作流</div>
      </>
    );
  }

  return (
    <>
      <h1>新建执行</h1>
      <div className="form-group">
        <label>工作流</label>
        <select value={selectedWf} onChange={(e) => setSelectedWf(e.target.value)}>
          {workflows.map((w) => (
            <option key={w.id} value={w.id}>
              {wfDisplayName(w.name, w.id)} · {w.id} ({w.stage_count} 环节)
            </option>
          ))}
        </select>
      </div>

      <div className="form-group">
        <label>标题（可选）</label>
        <input
          type="text"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="便于辨识的标签"
        />
      </div>

      <div className="form-group">
        <label>输入（key-value）</label>
        <div className="muted" style={{ fontSize: 12, marginBottom: 6 }}>
          提示：可将文件拖入 value 输入框，自动填入绝对路径。
        </div>
        <KvEditor rows={kvRows} onChange={setKvRows} />
      </div>

      <div className="form-group">
        <label>执行环节范围（默认全选；可拖动划选连续范围）</label>
        <StagePicker stages={stages} selected={stageRange} onChange={setStageRange} />
      </div>

      <button
        className="btn"
        onClick={onSubmit}
        disabled={submitting || !selectedWf}
      >
        {submitting ? "创建中…" : "创建并执行"}
      </button>{" "}
      <button
        className="btn secondary"
        onClick={() => navigate("/workflows")}
      >
        取消
      </button>
    </>
  );
}
