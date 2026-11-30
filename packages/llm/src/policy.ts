export const LLM_BILLING = ["go_included", "balance", "free_opencode_only"] as const;
export type LlmBilling = (typeof LLM_BILLING)[number];

export const LLM_AVAILABLE_VIA = ["api", "opencode", "both"] as const;
export type LlmAvailableVia = (typeof LLM_AVAILABLE_VIA)[number];

/** Ключи совпадают с taskKind, передаваемым LLM-провайдеру. */
export const LLM_TASKS = [
  "diagnostics_narrative",
  "content_generate",
  "meta_tag_edit",
  "topics_generate",
  "project_chat",
  "rubric",
  "intent",
  "neuro_extract",
  "citation_quality",
] as const;
export type LlmTask = (typeof LLM_TASKS)[number];

/** Tasks with a production resolver, grouped for the smart/economy preset UI. */
export const LLM_COMPLEX_TASKS = [
  "diagnostics_narrative",
  "content_generate",
  "project_chat",
  "citation_quality",
] as const satisfies readonly LlmTask[];
export const LLM_SIMPLE_TASKS = [
  "meta_tag_edit",
  "topics_generate",
] as const satisfies readonly LlmTask[];

export const LLM_TASK_LABELS: Record<LlmTask, string> = {
  diagnostics_narrative: "Интерпретация находок",
  content_generate: "Контент и ТЗ",
  meta_tag_edit: "Метатеги",
  topics_generate: "Темы для статей",
  project_chat: "Чат по проекту",
  rubric: "Рубрики",
  intent: "Классификация интента",
  neuro_extract: "Нейро-извлечение",
  citation_quality: "Качество цитирования",
};

/** Доступность модели в локальном каталоге, без данных о политиках провайдера. */
export interface LlmModelFacts {
  id: string;
  enabled?: boolean;
  health?: string;
}

export interface TaskModelChoice {
  model: string | null;
  source: "setting" | "fallback" | "default" | null;
  reason: string | null;
  skipped: Array<{ model: string; blockers: string[] }>;
}

/** Настройка задачи → замены → модель по умолчанию; выключенные не используются. */
export function chooseTaskModel(input: {
  preferred: string | null;
  fallback: readonly string[];
  defaultModel: string;
  facts: ReadonlyMap<string, LlmModelFacts>;
}): TaskModelChoice {
  const candidates: Array<{ model: string; source: TaskModelChoice["source"] }> = [];
  const seen = new Set<string>();
  const push = (model: string, source: TaskModelChoice["source"]): void => {
    if (!model || seen.has(model)) return;
    seen.add(model);
    candidates.push({ model, source });
  };
  if (input.preferred) push(input.preferred, "setting");
  for (const model of input.fallback) push(model, "fallback");
  push(input.defaultModel, "default");

  const skipped: TaskModelChoice["skipped"] = [];
  for (const candidate of candidates) {
    const facts = input.facts.get(candidate.model);
    const blockers: string[] = [];
    if (!facts) blockers.push("модели нет в каталоге");
    else {
      if (facts.enabled === false) blockers.push("модель выключена в каталоге");
      if (facts.health === "missing") blockers.push("модель исчезла из каталога провайдера");
    }
    if (blockers.length === 0) {
      return { model: candidate.model, source: candidate.source, reason: null, skipped };
    }
    skipped.push({ model: candidate.model, blockers });
  }
  return { model: null, source: null, reason: "нет доступной включённой модели LLM", skipped };
}
