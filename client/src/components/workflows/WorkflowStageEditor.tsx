/**
 * WorkflowStageEditor.tsx - 工作流环节属性编辑器（accordion 风格）。
 *
 * 折叠态：序号 + 名称 / id + 类型徽标 + 并发标识，整行可点击展开。
 * 展开态：编辑该环节的可配置属性（名称、类型、描述、脚本/命令/prompt 路径、
 * model、thinking、concurrency）。环节的 id 不可改（它是文件标识与 yaml
 * 匹配键）；环节的增删不在此支持（涉及脚本 / prompt 文件，交给外部编辑器）。
 *
 * 空字符串视作「未设置」：提交时由父组件转成 null / undefined，服务端
 * round-trip 写回时会从 yaml 中删除对应键。
 */
import { useState, type FormEvent } from "react";
import type { StageType, WorkflowStageForm } from "@/api/types";

interface Props {
  stage: WorkflowStageForm;
  index: number;
  onChange: (next: WorkflowStageForm) => void;
}

const STAGE_TYPES: StageType[] = ["script", "bash", "agent"];

/** thinking 可选值（与 pi 的 thinking level 对齐）；空串 = 未设置。 */
const THINKING_OPTIONS = ["", "off", "minimal", "low", "medium", "high", "xhigh", "max"];

export function WorkflowStageEditor({ stage, index, onChange }: Props) {
  const [expanded, setExpanded] = useState(false);

  const update = (patch: Partial<WorkflowStageForm>) => onChange({ ...stage, ...patch });

  // type 切换时清空旧类型专属字段，避免提交时残留（服务端也会清，但前端先清
  // 能让表单更干净，且切换回来时不会看到上次的值）。
  const onTypeChange = (next: StageType) => {
    const patch: Partial<WorkflowStageForm> = { type: next };
    if (next !== "script") patch.script = undefined;
    if (next !== "bash") patch.run = undefined;
    if (next !== "agent") {
      patch.prompt = undefined;
      patch.engine = undefined;
      patch.model = undefined;
      patch.thinking = undefined;
    }
    onChange({ ...stage, ...patch });
  };

  const concurrencyVal = stage.concurrency != null ? String(stage.concurrency) : "";

  // 阻止表单内点击冒泡到 header 触发折叠。
  const stopProp = (e: FormEvent) => e.stopPropagation();

  return (
    <div className={`wf-stage-edit${expanded ? " expanded" : ""}`}>
      <button
        type="button"
        className="wf-stage-edit-head"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
      >
        <span className="stage-idx">{index + 1}</span>
        <span className="wf-stage-edit-name">{stage.name || stage.id}</span>
        {stage.name && <span className="stage-id">{stage.id}</span>}
        <span className={`stage-type ${stage.type}`}>{stage.type}</span>
        {stage.concurrency != null && (
          <span className="stage-concurrency" title="跨执行并发上限">
            ≤{stage.concurrency}
          </span>
        )}
        <span className={`wf-stage-caret${expanded ? " open" : ""}`} aria-hidden="true">
          {"\u25BE"}
        </span>
      </button>
      {expanded && (
        <div className="wf-stage-edit-body" onClick={stopProp}>
          <div className="form-grid">
            <label className="form-field">
              <span>名称</span>
              <input
                type="text"
                value={stage.name ?? ""}
                placeholder={stage.id}
                onChange={(e) => update({ name: e.target.value || null })}
              />
            </label>
            <label className="form-field">
              <span>类型</span>
              <select value={stage.type} onChange={(e) => onTypeChange(e.target.value as StageType)}>
                {STAGE_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <label className="form-field">
            <span>描述</span>
            <textarea
              value={stage.description ?? ""}
              onChange={(e) => update({ description: e.target.value || null })}
              rows={2}
            />
          </label>

          {stage.type === "script" && (
            <label className="form-field">
              <span>脚本路径（相对工作流目录）</span>
              <input
                type="text"
                value={stage.script ?? ""}
                placeholder="extract_text.py"
                onChange={(e) => update({ script: e.target.value || undefined })}
              />
            </label>
          )}

          {stage.type === "bash" && (
            <label className="form-field">
              <span>{"命令（支持 ${{ var }} 模板）"}</span>
              <textarea
                value={stage.run ?? ""}
                placeholder={"echo ${{ name }}"}
                onChange={(e) => update({ run: e.target.value || undefined })}
                rows={3}
              />
            </label>
          )}

          {stage.type === "agent" && (
            <>
              <div className="form-grid">
                <label className="form-field">
                  <span>Prompt 文件（相对工作流目录）</span>
                  <input
                    type="text"
                    value={stage.prompt ?? ""}
                    placeholder="summary.agent.md"
                    onChange={(e) => update({ prompt: e.target.value || undefined })}
                  />
                </label>
                <label className="form-field">
                  <span>引擎</span>
                  <input
                    type="text"
                    value={stage.engine ?? "pi"}
                    onChange={(e) => update({ engine: e.target.value || undefined })}
                  />
                </label>
              </div>
              <div className="form-grid">
                <label className="form-field">
                  <span>
                    模型 <span className="muted">（建议写完整 provider/model_id）</span>
                  </span>
                  <input
                    type="text"
                    value={stage.model ?? ""}
                    placeholder="Volcengine Coding Plan/glm-5.2[1m]"
                    onChange={(e) => update({ model: e.target.value || undefined })}
                  />
                </label>
                <label className="form-field">
                  <span>思考级别</span>
                  <select
                    value={stage.thinking ?? ""}
                    onChange={(e) => update({ thinking: e.target.value || undefined })}
                  >
                    {THINKING_OPTIONS.map((t) => (
                      <option key={t} value={t}>
                        {t === "" ? "（默认）" : t}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            </>
          )}

          <label className="form-field">
            <span>
              跨执行并发上限{" "}
              <span className="muted">（留空 = 不限；批量并行时限流同环节）</span>
            </span>
            <input
              type="number"
              min={1}
              value={concurrencyVal}
              placeholder="不限"
              onChange={(e) => {
                const v = e.target.value;
                update({ concurrency: v === "" ? undefined : Math.max(1, parseInt(v, 10) || 1) });
              }}
            />
          </label>
        </div>
      )}
    </div>
  );
}
