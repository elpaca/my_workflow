/**
 * WorkflowInputsEditor.tsx - 工作流默认输入键编辑器。
 *
 * 行式表格：每行一个 input（key / value / description / 删除），末尾「+ 添加输入」。
 * inputs 只是前端预填的便利项，不被运行时校验，所以 key 允许任意字符串；
 * 但 key 重复或为空时服务端会 422（保存时校验）。
 *
 * value / description 空串视作未设置，提交时转 null。
 */
import type { WorkflowInputForm } from "@/api/types";

interface Props {
  inputs: WorkflowInputForm[];
  onChange: (next: WorkflowInputForm[]) => void;
}

export function WorkflowInputsEditor({ inputs, onChange }: Props) {
  const update = (i: number, patch: Partial<WorkflowInputForm>) => {
    const next = inputs.map((inp, idx) => (idx === i ? { ...inp, ...patch } : inp));
    onChange(next);
  };
  const remove = (i: number) => onChange(inputs.filter((_, idx) => idx !== i));
  const add = () => onChange([...inputs, { key: "", value: "", description: "" }]);

  return (
    <div className="wf-inputs-edit">
      <div className="wf-inputs-row wf-inputs-head">
        <span>键</span>
        <span>默认值</span>
        <span>说明</span>
        <span /> {/* 删除按钮列 */}
      </div>
      {inputs.map((inp, i) => (
        <div className="wf-inputs-row" key={i}>
          <input
            type="text"
            value={inp.key}
            placeholder="input_key"
            onChange={(e) => update(i, { key: e.target.value })}
          />
          <input
            type="text"
            value={inp.value}
            placeholder="（可选）"
            onChange={(e) => update(i, { value: e.target.value })}
          />
          <input
            type="text"
            value={inp.description}
            placeholder="（可选）"
            onChange={(e) => update(i, { description: e.target.value })}
          />
          <button
            type="button"
            className="icon-btn wf-inputs-del"
            title="删除此输入"
            onClick={() => remove(i)}
          >
            {"\u2715"}
          </button>
        </div>
      ))}
      {inputs.length === 0 && (
        <div className="muted wf-inputs-empty">暂无默认输入。执行时可自由填写任意键值。</div>
      )}
      <button type="button" className="btn sm secondary wf-inputs-add" onClick={add}>
        + 添加输入
      </button>
    </div>
  );
}
