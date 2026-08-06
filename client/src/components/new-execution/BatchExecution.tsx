/**
 * BatchExecution.tsx - 新建执行（批量表格输入）。
 *
 * 选择工作流 + 共享环节范围 + 表格输入（每行一个执行，每列一个参数）。
 * 提交时逐行调用 createExecution，显示进度，完成后跳转执行记录。
 *
 * 每行标题由工作流的 execution_title 模板自动渲染（针对该行 inputs），
 * 因此无需手填标题；若工作流未配置模板则回退显示执行 id。
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useWorkflow, useWorkflows } from "@/api/hooks";
import { ApiError, api } from "@/api/client";
import { useCanBack, useNav } from "@/lib/nav";
import { BackButton } from "@/components/common/BackButton";
import { addHistoryBatch } from "@/lib/inputHistory";
import { BatchInputsTable } from "./BatchInputsTable";
import { StagePicker } from "./StagePicker";
import { WorkflowSelect } from "./WorkflowSelect";
import { useUiStore } from "@/store/ui";
import type { CreateExecutionBody } from "@/api/types";

/** 页头：标题（loading / error / 主表单共用）。新建执行可经侧栏二级项进入（无回退历史）
 * 或从工作流详情/列表下钻进入（有回退历史）；左上角 BackButton 自动按是否有历史显隐。 */
function NewExecHeader() {
  return (
    <div className="row mb16" style={{ gap: 10, alignItems: "center" }}>
      <BackButton />
      <h1 style={{ margin: 0 }}>新建执行</h1>
    </div>
  );
}

export function BatchExecution({ preselectWf }: { preselectWf: string | null }) {
  const nav = useNav();
  const canBack = useCanBack();
  const pushToast = useUiStore((s) => s.pushToast);
  const qc = useQueryClient();
  const { data: wfListData, isLoading, error } = useWorkflows();
  const workflows = useMemo(
    () => wfListData?.workflows ?? [],
    [wfListData],
  );

  const [selectedWf, setSelectedWf] = useState<string>("");
  // 列 = 参数 key；行 = 一次执行的各列值。始终至少 1 列。
  const [columns, setColumns] = useState<string[]>([""]);
  const [rows, setRows] = useState<string[][]>([[""]]);
  const [stageRange, setStageRange] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [progress, setProgress] = useState<{
    ok: number;
    fail: number;
    total: number;
  } | null>(null);
  // colWfRef 记录「已为哪个 workflow 预填过列」，避免 detail refetch 覆盖
  // 用户后续编辑（与原 NewExecution 的 kvWfRef 同理）。
  const colWfRef = useRef<string | null>(null);

  // 初始化选中工作流：优先 preselect，否则第一个
  useEffect(() => {
    if (selectedWf) return;
    if (preselectWf) setSelectedWf(preselectWf);
    else if (workflows.length) setSelectedWf(workflows[0]!.id);
  }, [preselectWf, workflows, selectedWf]);

  const wfDetailQ = useWorkflow(selectedWf || null);
  const stages = wfDetailQ.data?.stages ?? [];

  // 切换工作流时清空 stage range，并重置列预填记账。
  useEffect(() => {
    setStageRange([]);
    colWfRef.current = null;
  }, [selectedWf]);

  // 按所选 workflow 的默认 inputs 预填列名（仅切换到新 workflow 且其
  // detail 已加载时执行一次，不覆盖用户后续编辑）。
  useEffect(() => {
    if (!selectedWf) return;
    if (colWfRef.current === selectedWf) return;
    const detail = wfDetailQ.data;
    if (!detail) return; // 等待 detail 加载
    const inputs = detail.inputs ?? [];
    const cols = inputs.length ? inputs.map((i) => i.key) : [""];
    setColumns(cols);
    setRows([new Array(cols.length).fill("")]);
    // 默认全选所有环节（卡片式选择器的初始状态）。
    setStageRange(detail.stages.map((s) => s.id));
    colWfRef.current = selectedWf;
  }, [selectedWf, wfDetailQ.data]);

  const onSubmit = async () => {
    if (!selectedWf) {
      pushToast("error", "请先选择工作流");
      return;
    }
    // 收集每行的 inputs：跳过空 key / 空值；全空行不产生执行。
    const execInputs: Record<string, string>[] = [];
    for (const r of rows) {
      const inputs: Record<string, string> = {};
      let hasAny = false;
      for (let j = 0; j < columns.length; j++) {
        const k = (columns[j] ?? "").trim();
        const v = (r[j] ?? "").trim();
        if (k && v) {
          inputs[k] = v;
          hasAny = true;
        }
      }
      if (hasAny) execInputs.push(inputs);
    }
    if (execInputs.length === 0) {
      pushToast("error", "请至少填写一行有效输入（参数名与值均非空）");
      return;
    }

    setSubmitting(true);
    setProgress({ ok: 0, fail: 0, total: execInputs.length });
    let ok = 0;
    let fail = 0;
    let firstErr = "";
    // 记录成功创建的参数值到历史，供下次填充复用。
    const recorded: { key: string; value: string }[] = [];
    for (const inputs of execInputs) {
      try {
        const body: CreateExecutionBody = { workflow: selectedWf, inputs };
        if (stageRange.length) body.stage_range = stageRange;
        await api.createExecution(body);
        ok++;
        for (const [k, v] of Object.entries(inputs)) {
          recorded.push({ key: k, value: v });
        }
      } catch (e) {
        fail++;
        if (!firstErr) firstErr = e instanceof ApiError ? e.message : String(e);
      }
      setProgress({ ok, fail, total: execInputs.length });
    }
    if (recorded.length) addHistoryBatch(selectedWf, recorded);
    setSubmitting(false);
    // 逐行直接调 api（非 mutation hook），最后统一失效一次，避免 N 次失效。
    qc.invalidateQueries({ queryKey: ["executions"] });
    if (ok > 0) {
      pushToast(
        "success",
        `成功创建 ${ok} 个执行${fail ? `，失败 ${fail} 个` : ""}`,
      );
      // 提交完成：跳到执行记录列表（重置链为 [工作流根, 执行记录]，不留已提交的表单页）。
      nav.resetTo("/executions");
    } else {
      pushToast("error", `全部创建失败：${firstErr || "未知错误"}`);
    }
  };

  if (isLoading) {
    return (
      <>
        <NewExecHeader />
        <div className="empty">加载中…</div>
      </>
    );
  }
  if (error) {
    const msg = error instanceof Error ? error.message : String(error);
    return (
      <>
        <NewExecHeader />
        <div className="error-banner">{msg}</div>
      </>
    );
  }
  if (!workflows.length) {
    return (
      <>
        <NewExecHeader />
        <div className="error-banner">暂无可用工作流</div>
      </>
    );
  }

  return (
    <>
      <NewExecHeader />
      <div className="form-group">
        <label>
          工作流 <span className="req">*</span>
        </label>
        <WorkflowSelect
          workflows={workflows}
          value={selectedWf}
          onChange={setSelectedWf}
        />
      </div>

      <div className="form-group">
        <label>输入参数</label>
        <div className="muted" style={{ fontSize: 12, marginBottom: 6 }}>
          提示：拖入多个文件至单元格可自动扩展多行；选中单元格后拖动右下角填充柄或双击可自动填充。
        </div>
        <BatchInputsTable
          workflowId={selectedWf}
          columns={columns}
          rows={rows}
          onColumnsChange={setColumns}
          onRowsChange={setRows}
        />
      </div>

      <div className="form-group">
        <label>
          执行环节范围 <span className="req">*</span>
        </label>
        <StagePicker stages={stages} selected={stageRange} onChange={setStageRange} />
      </div>

      <button
        className="btn"
        onClick={onSubmit}
        disabled={submitting || !selectedWf}
      >
        {submitting && progress
          ? `创建中… (${progress.ok + progress.fail}/${progress.total})`
          : "创建并执行"}
      </button>{" "}
      <button className="btn secondary" onClick={() => (canBack ? nav.back() : nav.resetTo("/workflows"))}>
        取消
      </button>
    </>
  );
}
