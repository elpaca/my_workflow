/**
 * ConcurrencySection.tsx - 各类型 stage 全局并发上限编辑表单。
 *
 * 每个类型一行：一个「不限」复选框 + 一个正整数输入框。
 * 保存时 PUT /api/settings，服务端写回 config.json 并即时重建 per-type
 * 信号量（无需重启服务器；过渡期并发数可能瞬时超出上限，随后收敛，
 * 对本地单用户工具可接受）。
 */
import { useMemo, useState } from "react";
import { useUpdateSettings } from "@/api/hooks";
import { useUiStore } from "@/store/ui";
import type { StageType } from "@/api/types";

const STAGE_TYPES: StageType[] = ["script", "bash", "agent"];

const TYPE_DESC: Record<StageType, string> = {
  script: "脚本环节（uv run python）",
  bash: "Bash 环节（bash -c）",
  agent: "Agent 环节（pi --mode json）；默认限流以保护 LLM 接口",
};

/** 表单行：不限（null）或一个正整数字符串缓冲。 */
interface TypeForm {
  unlimited: boolean;
  text: string;
}
/** 各类型表单：以 StageType 为键的具体类型（非索引签名，避免 noUncheckedIndexedAccess 带来 undefined）。 */
type FormMap = Record<StageType, TypeForm>;

function toForm(by_type: Record<string, number | null>): FormMap {
  const mk = (t: StageType): TypeForm => {
    const v = by_type[t];
    return v == null
      ? { unlimited: true, text: "" }
      : { unlimited: false, text: String(v) };
  };
  return { script: mk("script"), bash: mk("bash"), agent: mk("agent") };
}

/** 表单当前解析出的值（null=不限）；无法解析时返回 undefined 表示非法。 */
function formValue(f: TypeForm): number | null | undefined {
  if (f.unlimited) return null;
  const n = Number(f.text);
  if (!Number.isInteger(n) || n < 1) return undefined;
  return n;
}

export function ConcurrencySection({
  initial,
}: {
  initial: Record<string, number | null>;
}) {
  const pushToast = useUiStore((s) => s.pushToast);
  const updateMut = useUpdateSettings();
  const [form, setForm] = useState<FormMap>(() => toForm(initial));

  // 是否有未保存更改（逐类型对比解析值与初始值）
  const dirty = useMemo(() => {
    for (const t of STAGE_TYPES) {
      const cur = formValue(form[t]);
      const init = initial[t] ?? null;
      if ((cur ?? null) !== init) return true;
    }
    return false;
  }, [form, initial]);

  const onSave = async () => {
    // 先整体校验，任一非法即报错并中止（不发送部分更新）
    const by_type: Record<string, number | null> = {};
    for (const t of STAGE_TYPES) {
      const v = formValue(form[t]);
      if (v === undefined) {
        pushToast("error", `${t}：请输入正整数或勾选「不限」`);
        return;
      }
      by_type[t] = v;
    }
    try {
      await updateMut.mutateAsync({ concurrency: { by_type } });
      pushToast("success", "并发设置已保存并即时生效");
    } catch (e) {
      pushToast("error", e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="card" style={{ marginBottom: 20 }}>
      <div className="card-title">环节并发上限</div>
      <p className="muted" style={{ fontSize: 12, marginBottom: 14 }}>
        限制各类型环节跨所有工作流 / 执行的全局最大并发数，用于保护共享下游资源
        （如 LLM 接口限流）。保存后即时生效，无需重启服务器。
      </p>

      {STAGE_TYPES.map((t) => (
        <div className="form-group" key={t}>
          <label>{t}</label>
          <div className="row" style={{ gap: 12, alignItems: "center", flexWrap: "wrap" }}>
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={form[t].unlimited}
                onChange={(e) =>
                  setForm((f) => ({
                    ...f,
                    [t]: {
                      unlimited: e.target.checked,
                      text: f[t].text || "1",
                    },
                  }))
                }
              />
              不限
            </label>
            <input
              type="number"
              min={1}
              step={1}
              className="concurrency-input"
              value={form[t].unlimited ? "" : form[t].text}
              disabled={form[t].unlimited}
              onChange={(e) =>
                setForm((f) => ({
                  ...f,
                  [t]: { unlimited: false, text: e.target.value },
                }))
              }
            />
            <span className="muted" style={{ fontSize: 12 }}>
              {TYPE_DESC[t]}
            </span>
          </div>
        </div>
      ))}

      <div className="row" style={{ gap: 10, alignItems: "center" }}>
        <button
          className="btn"
          onClick={onSave}
          disabled={!dirty || updateMut.isPending}
        >
          {updateMut.isPending ? "保存中…" : "保存"}
        </button>
        {dirty && (
          <span className="muted" style={{ fontSize: 12 }}>
            有未保存的更改
          </span>
        )}
      </div>
    </div>
  );
}
