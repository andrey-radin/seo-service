"use client";

import { useMemo } from "react";

/**
 * Визуальный конструктор шагов пользовательского сценария.
 * Собирает spec формата { steps: [{ id, ref, kind?, input, dependsOn, condition? }] }
 * без ручного JSON: выбор шага из реестра, порядок, зависимости, условие.
 * input шага остаётся JSON-текстом — схемы входов разные у каждого инструмента,
 * а сборка форм из Zod-схем — отдельная задача.
 */

export interface StepDraft {
  id: string;
  ref: string;
  kind: "" | "tool" | "pipeline";
  inputText: string;
  dependsOn: string[];
  condEnabled: boolean;
  condPath: string;
  condMode: "exists" | "missing" | "equals";
  condValue: string;
}

export interface PipelineRef {
  id: string;
  kind: "tool" | "pipeline";
  titleRu: string;
}

const inputClass = "w-full rounded-lg border border-border px-3 py-2 font-mono text-xs";
const labelClass = "text-xs text-muted-foreground";
const secondaryClass = "rounded-md border border-border px-2 py-1 text-xs text-foreground/80 hover:bg-muted disabled:opacity-50";

let draftCounter = 0;
export function nextStepId(prefix = "step"): string {
  draftCounter += 1;
  return `${prefix}${draftCounter}`;
}

export function emptyStepDraft(refs: PipelineRef[]): StepDraft {
  return {
    id: nextStepId(),
    ref: refs[0]?.id ?? "",
    kind: "",
    inputText: "{}",
    dependsOn: [],
    condEnabled: false,
    condPath: "",
    condMode: "exists",
    condValue: "",
  };
}

/** Spec → черновики для редактора. null — spec не соответствует ожидаемой форме. */
export function specToDrafts(spec: unknown): StepDraft[] | null {
  if (typeof spec !== "object" || spec === null) return null;
  const steps = (spec as { steps?: unknown }).steps;
  if (!Array.isArray(steps)) return null;
  const drafts: StepDraft[] = [];
  for (const raw of steps) {
    if (typeof raw !== "object" || raw === null) return null;
    const step = raw as Record<string, unknown>;
    if (typeof step.id !== "string" || typeof step.ref !== "string") return null;
    const condition = step.condition as Record<string, unknown> | undefined;
    drafts.push({
      id: step.id,
      ref: step.ref,
      kind: step.kind === "tool" || step.kind === "pipeline" ? step.kind : "",
      inputText: JSON.stringify(step.input ?? {}, null, 2),
      dependsOn: Array.isArray(step.dependsOn)
        ? step.dependsOn.filter((dep): dep is string => typeof dep === "string")
        : [],
      condEnabled: condition !== undefined && condition !== null,
      condPath: typeof condition?.path === "string" ? condition.path : "",
      condMode:
        condition?.exists === true
          ? "exists"
          : condition?.exists === false
            ? "missing"
            : "equals",
      condValue:
        condition?.equals === undefined || condition?.equals === null
          ? ""
          : typeof condition.equals === "string"
            ? condition.equals
            : JSON.stringify(condition.equals),
    });
  }
  return drafts;
}

export interface DraftsIssue {
  index: number;
  message: string;
}

/** Черновики → spec. Возвращает issues вместо исключений — их показывает форма. */
export function draftsToSpec(
  drafts: readonly StepDraft[],
): { spec: { steps: Record<string, unknown>[] } | null; issues: DraftsIssue[] } {
  const issues: DraftsIssue[] = [];
  const seen = new Set<string>();
  const steps = drafts.map((draft, index) => {
    if (!/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(draft.id)) {
      issues.push({ index, message: `шаг ${index + 1}: id — латиница, цифры, _ - (не с цифры)` });
    }
    if (seen.has(draft.id)) {
      issues.push({ index, message: `шаг ${index + 1}: id «${draft.id}» повторяется` });
    }
    seen.add(draft.id);
    if (draft.ref.trim() === "") {
      issues.push({ index, message: `шаг ${index + 1}: не выбран инструмент/сценарий` });
    }
    let input: unknown = {};
    try {
      input = JSON.parse(draft.inputText || "{}");
      if (typeof input !== "object" || input === null || Array.isArray(input)) {
        issues.push({ index, message: `шаг ${index + 1}: input должен быть JSON-объектом` });
      }
    } catch {
      issues.push({ index, message: `шаг ${index + 1}: input — невалидный JSON` });
    }
    const step: Record<string, unknown> = {
      id: draft.id,
      ref: draft.ref.trim(),
      input,
      dependsOn: draft.dependsOn,
    };
    if (draft.kind !== "") step.kind = draft.kind;
    if (draft.condEnabled) {
      if (draft.condPath.trim() === "") {
        issues.push({ index, message: `шаг ${index + 1}: условие без пути (например input.region)` });
      } else if (draft.condMode === "equals") {
        step.condition = { path: draft.condPath.trim(), equals: draft.condValue };
      } else {
        step.condition = { path: draft.condPath.trim(), exists: draft.condMode === "exists" };
      }
    }
    return step;
  });
  for (const [index, draft] of drafts.entries()) {
    for (const dep of draft.dependsOn) {
      if (dep === draft.id) {
        issues.push({ index, message: `шаг ${index + 1}: нельзя зависеть от самого себя` });
      } else if (!seen.has(dep)) {
        issues.push({ index, message: `шаг ${index + 1}: зависимость «${dep}» не найдена` });
      }
    }
  }
  return { spec: issues.length > 0 ? null : { steps }, issues };
}

export default function PipelineStepBuilder({
  drafts,
  onChange,
  refs,
}: {
  drafts: StepDraft[];
  onChange: (drafts: StepDraft[]) => void;
  refs: PipelineRef[];
}) {
  const tools = useMemo(() => refs.filter((ref) => ref.kind === "tool"), [refs]);
  const pipelines = useMemo(() => refs.filter((ref) => ref.kind === "pipeline"), [refs]);

  function update(index: number, patch: Partial<StepDraft>): void {
    onChange(drafts.map((draft, i) => (i === index ? { ...draft, ...patch } : draft)));
  }

  function move(index: number, delta: -1 | 1): void {
    const target = index + delta;
    if (target < 0 || target >= drafts.length) return;
    const next = [...drafts];
    [next[index], next[target]] = [next[target]!, next[index]!];
    onChange(next);
  }

  function remove(index: number): void {
    const removed = drafts[index]!;
    onChange(
      drafts
        .filter((_, i) => i !== index)
        .map((draft) => ({
          ...draft,
          dependsOn: draft.dependsOn.filter((dep) => dep !== removed.id),
        })),
    );
  }

  function addStep(): void {
    onChange([...drafts, emptyStepDraft(refs)]);
  }

  return (
    <div className="space-y-3">
      {drafts.map((draft, index) => (
        <div key={index} className="rounded-lg border border-border p-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-muted-foreground">Шаг {index + 1}</span>
            <input
              className="w-28 rounded-md border border-border px-2 py-1 font-mono text-xs"
              value={draft.id}
              onChange={(e) => update(index, { id: e.target.value })}
              title="id шага — на него ссылаются dependsOn"
            />
            <select
              className="flex-1 rounded-md border border-border px-2 py-1 text-xs"
              value={draft.ref}
              onChange={(e) => {
                const ref = refs.find((item) => item.id === e.target.value);
                update(index, { ref: e.target.value, kind: ref?.kind ?? "" });
              }}
            >
              <optgroup label="Инструменты">
                {tools.map((ref) => (
                  <option key={ref.id} value={ref.id}>{ref.titleRu} ({ref.id})</option>
                ))}
              </optgroup>
              <optgroup label="Сценарии">
                {pipelines.map((ref) => (
                  <option key={ref.id} value={ref.id}>{ref.titleRu} ({ref.id})</option>
                ))}
              </optgroup>
            </select>
            <button type="button" className={secondaryClass} disabled={index === 0} onClick={() => move(index, -1)}>↑</button>
            <button type="button" className={secondaryClass} disabled={index === drafts.length - 1} onClick={() => move(index, 1)}>↓</button>
            <button type="button" className={secondaryClass} onClick={() => remove(index)}>Удалить</button>
          </div>

          <div className="mt-2 grid gap-2 md:grid-cols-2">
            <label className={labelClass}>
              Входные параметры шага (JSON; шаблоны {"{{input.x}}"}, {"{{project.domain}}"}, {"{{ctx.region}}"})
              <textarea
                className={`${inputClass} mt-1 h-20`}
                value={draft.inputText}
                onChange={(e) => update(index, { inputText: e.target.value })}
                spellCheck={false}
              />
            </label>
            <div>
              <span className={labelClass}>Зависит от шагов</span>
              <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1">
                {drafts
                  .filter((other) => other.id !== draft.id && other.id !== "")
                  .map((other) => (
                    <label key={other.id} className="flex items-center gap-1 text-xs text-foreground/80">
                      <input
                        type="checkbox"
                        checked={draft.dependsOn.includes(other.id)}
                        onChange={(e) =>
                          update(index, {
                            dependsOn: e.target.checked
                              ? [...draft.dependsOn, other.id]
                              : draft.dependsOn.filter((dep) => dep !== other.id),
                          })
                        }
                      />
                      {other.id}
                    </label>
                  ))}
                {drafts.length <= 1 && <span className="text-xs text-muted-foreground">—</span>}
              </div>
              <label className="mt-2 flex items-center gap-2 text-xs text-foreground/80">
                <input
                  type="checkbox"
                  checked={draft.condEnabled}
                  onChange={(e) => update(index, { condEnabled: e.target.checked })}
                />
                Условие запуска
              </label>
              {draft.condEnabled && (
                <div className="mt-1 flex flex-wrap items-center gap-2">
                  <input
                    className="w-40 rounded-md border border-border px-2 py-1 font-mono text-xs"
                    placeholder="input.region"
                    value={draft.condPath}
                    onChange={(e) => update(index, { condPath: e.target.value })}
                  />
                  <select
                    className="rounded-md border border-border px-2 py-1 text-xs"
                    value={draft.condMode}
                    onChange={(e) => update(index, { condMode: e.target.value as StepDraft["condMode"] })}
                  >
                    <option value="exists">существует</option>
                    <option value="missing">отсутствует</option>
                    <option value="equals">равно</option>
                  </select>
                  {draft.condMode === "equals" && (
                    <input
                      className="w-32 rounded-md border border-border px-2 py-1 font-mono text-xs"
                      placeholder="значение"
                      value={draft.condValue}
                      onChange={(e) => update(index, { condValue: e.target.value })}
                    />
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      ))}
      <button type="button" className={secondaryClass} onClick={addStep}>
        + Добавить шаг
      </button>
    </div>
  );
}
