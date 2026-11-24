/**
 * §9.4: политика допуска моделей к клиентским данным.
 *
 * Каталог `llm_models` описывает факты провайдера (обучается ли на данных,
 * сколько хранит, где недоступна, как оплачивается). Политика превращает эти
 * факты в решение: можно ли модель использовать, нужно ли подтверждение
 * владельца, о чём предупредить.
 *
 * Три режима:
 *  - `strict` (по умолчанию) — обучающиеся на данных и хранящие дольше нуля
 *    модели запрещены, недоступные в регионе запрещены, оплата только
 *    `go_included`/`free_opencode_only`;
 *  - `relaxed` — хранение допустимо с предупреждением, обучение на данных
 *    требует явного opt-in по модели и подтверждения, платный баланс —
 *    предупреждение;
 *  - `custom` — запретов нет, но факты риска по-прежнему показываются и
 *    обучение на данных требует подтверждения.
 *
 * PII-фильтр действует всегда и от режима не зависит (§9.4) — поэтому его
 * здесь нет: это не выбор политики, а безусловный шаг обработки.
 *
 * Функция чистая: сеть и БД — у вызывающего. Одно и то же решение можно
 * показать в UI, записать в audit_log и проверить тестом.
 */

export const LLM_POLICY_MODES = ["strict", "relaxed", "custom"] as const;
export type LlmPolicyMode = (typeof LLM_POLICY_MODES)[number];

export const LLM_BILLING = ["go_included", "balance", "free_opencode_only"] as const;
export type LlmBilling = (typeof LLM_BILLING)[number];

export const LLM_AVAILABLE_VIA = ["api", "opencode", "both"] as const;
export type LlmAvailableVia = (typeof LLM_AVAILABLE_VIA)[number];

/**
 * Задачи, для которых задаётся модель по умолчанию (§9.3).
 *
 * Ключ — `taskKind`, который реально уходит в `completeStructured`: именно по
 * нему выбирается модель, поэтому настройка не может «разъехаться» с вызовом.
 */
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

/** Факты о модели: ровно то, что приходит из каталога провайдера/курируемой таблицы. */
export interface LlmModelFacts {
  id: string;
  trainsOnData: boolean;
  /** `null` — провайдер не сообщает срок; это не то же самое, что «не хранит». */
  retentionDays: number | null;
  /** Регионы, где модель недоступна (ISO-код, например `RU`). */
  regionRestrictions?: readonly string[];
  billing: LlmBilling;
  availableVia: LlmAvailableVia;
  /** Администратор выключил модель вручную. */
  enabled?: boolean;
  /** `missing` — модель исчезла из каталога провайдера (§9.9). */
  health?: string;
}

/** Точечные послабления по модели: осознанный выбор владельца, а не «тихий» обход. */
export interface LlmModelOverride {
  allowTrainsOnData?: boolean;
  allowRetention?: boolean;
  allowBalance?: boolean;
}

export interface LlmPolicyConfig {
  mode: LlmPolicyMode;
  perModelOverrides?: Readonly<Record<string, LlmModelOverride>>;
}

export interface PolicyDecision {
  /** Модель можно использовать в текущем режиме. */
  allowed: boolean;
  /** Нужно подтверждение владельца перед первым использованием (§9.4). */
  requiresConfirmation: boolean;
  /** Почему нельзя. Пусто, если `allowed`. */
  blockers: string[];
  /** О чём предупредить, даже если использовать можно. */
  warnings: string[];
}

const REGION_RU = "RU";

function overrideOf(config: LlmPolicyConfig, modelId: string): LlmModelOverride {
  return config.perModelOverrides?.[modelId] ?? {};
}

/**
 * Решение по одной модели для клиентских данных.
 *
 * Порядок важен: сначала «модель вообще существует и включена», потом риски
 * данных, потом деньги. Иначе выключенная модель с идеальной политикой
 * выглядела бы доступной.
 */
export function evaluateModelPolicy(
  facts: LlmModelFacts,
  config: LlmPolicyConfig,
): PolicyDecision {
  const blockers: string[] = [];
  const warnings: string[] = [];
  let requiresConfirmation = false;

  if (facts.enabled === false) {
    blockers.push("модель выключена в каталоге");
  }
  if (facts.health === "missing") {
    blockers.push("модель исчезла из каталога провайдера (§9.9)");
  }

  const override = overrideOf(config, facts.id);
  const unavailableInRu = (facts.regionRestrictions ?? []).includes(REGION_RU);

  if (unavailableInRu) {
    if (config.mode === "custom") {
      warnings.push("модель недоступна из РФ: вызов из стенда будет падать");
    } else {
      blockers.push("модель недоступна в регионе (RU)");
    }
  }

  if (facts.trainsOnData) {
    if (config.mode === "strict") {
      blockers.push("модель обучается на переданных данных (strict запрещает)");
    } else if (config.mode === "relaxed") {
      if (override.allowTrainsOnData) {
        requiresConfirmation = true;
        warnings.push("модель обучается на данных: включено точечным послаблением");
      } else {
        blockers.push("модель обучается на данных: нужен opt-in по модели");
      }
    } else {
      requiresConfirmation = true;
      warnings.push("модель обучается на переданных данных");
    }
  }

  if (facts.retentionDays === null) {
    warnings.push("провайдер не сообщает срок хранения данных");
  } else if (facts.retentionDays > 0) {
    if (config.mode === "strict" && !override.allowRetention) {
      blockers.push(`провайдер хранит данные ${facts.retentionDays} дн. (strict запрещает)`);
    } else {
      warnings.push(`провайдер хранит данные ${facts.retentionDays} дн.`);
    }
  }

  if (facts.billing === "balance") {
    if (config.mode === "strict" && !override.allowBalance) {
      blockers.push("модель платная с баланса (strict требует go_included/free)");
    } else {
      warnings.push("вызовы списываются с баланса провайдера");
    }
  }

  if (facts.billing === "free_opencode_only" && facts.availableVia === "api") {
    blockers.push("free-модель доступна только через opencode, а не по API (§9.2)");
  }

  return {
    allowed: blockers.length === 0,
    requiresConfirmation: blockers.length === 0 && requiresConfirmation,
    blockers,
    warnings,
  };
}

/**
 * Выбор модели для задачи: настройка workspace → её fallback-цепочка → модель
 * по умолчанию из env. Возвращается первая модель, которую политика пропускает.
 *
 * Если ничего не подошло, `model: null` и `reason` — честный отказ, а не
 * «возьмём что-нибудь» (§28.8).
 */
export interface TaskModelChoice {
  model: string | null;
  /** Какой вариант выбран: настройка, замена или дефолт. */
  source: "setting" | "fallback" | "default" | null;
  reason: string | null;
  /** Модели, которые пришлось пропустить, и почему. */
  skipped: Array<{ model: string; blockers: string[] }>;
}

export function chooseTaskModel(input: {
  preferred: string | null;
  fallback: readonly string[];
  defaultModel: string;
  /** Факты по известным моделям; отсутствующая модель считается недоступной. */
  facts: ReadonlyMap<string, LlmModelFacts>;
  policy: LlmPolicyConfig;
}): TaskModelChoice {
  const candidates: Array<{ model: string; source: TaskModelChoice["source"] }> = [];
  const seen = new Set<string>();
  const push = (model: string, source: TaskModelChoice["source"]): void => {
    if (seen.has(model)) return;
    seen.add(model);
    candidates.push({ model, source });
  };
  if (input.preferred) push(input.preferred, "setting");
  for (const model of input.fallback) push(model, "fallback");
  push(input.defaultModel, "default");

  const skipped: Array<{ model: string; blockers: string[] }> = [];
  for (const candidate of candidates) {
    const facts = input.facts.get(candidate.model);
    if (!facts) {
      skipped.push({ model: candidate.model, blockers: ["модели нет в каталоге"] });
      continue;
    }
    const decision = evaluateModelPolicy(facts, input.policy);
    if (decision.allowed) {
      return { model: candidate.model, source: candidate.source, reason: null, skipped };
    }
    skipped.push({ model: candidate.model, blockers: decision.blockers });
  }

  return {
    model: null,
    source: null,
    reason: "ни одна модель не проходит политику — LLM-шаг будет недоступен",
    skipped,
  };
}

/** Требует ли модель подтверждения владельца при включении (для audit_log). */
export function needsTrainingConsent(facts: LlmModelFacts, config: LlmPolicyConfig): boolean {
  return evaluateModelPolicy(facts, config).requiresConfirmation;
}
