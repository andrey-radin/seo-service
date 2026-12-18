/**
 * §9.9: drift каталога моделей.
 *
 * Провайдер меняет список моделей без предупреждения: модель может исчезнуть,
 * переименоваться или появиться новая. Молча продолжать работать «на удаче»
 * нельзя — иначе задачи начнут падать с `bad_request` в самый неподходящий
 * момент. Поэтому синхронизация каталога сравнивает прежний и текущий списки и
 * даёт:
 *  - что появилось и что исчезло;
 *  - исчезла ли модель по умолчанию;
 *  - рабочую цепочку fallback (из настроек, без исчезнувших моделей);
 *  - готовое уведомление `model_drift` (warning, требует действия), если модель
 *    по умолчанию пропала и заменить её нечем.
 *
 * Модуль чистый: сеть и БД — у вызывающего. Это позволяет проверять правила
 * тестами без провайдера.
 */

export interface CatalogDriftOptions {
  /** Модель по умолчанию из env/настроек. */
  defaultModel: string;
  /** Цепочка замен из `llm_settings.fallback` (в порядке приоритета). */
  fallback?: readonly string[];
}

export interface CatalogDrift {
  /** Появились у провайдера, в каталоге их не было. */
  added: string[];
  /** Были в каталоге, у провайдера исчезли. */
  removed: string[];
  /** Модель по умолчанию исчезла из каталога провайдера. */
  defaultMissing: boolean;
  /** Замены из настроек, которых больше нет. */
  fallbackMissing: string[];
  /** Замены, которые реально доступны (в порядке настроек). */
  effectiveFallback: string[];
  /** Нужен переход на замену: модель по умолчанию недоступна. */
  needsFallback: boolean;
  /** Заменять нечем — задача встанет, нужно решение владельца. */
  blocked: boolean;
}

/** Сравнение списков: множества, порядок не важен, дубли игнорируются. */
export function detectCatalogDrift(
  previous: readonly string[],
  current: readonly string[],
  options: CatalogDriftOptions,
): CatalogDrift {
  const before = new Set(previous);
  const now = new Set(current);

  const added = [...now].filter((id) => !before.has(id)).sort();
  const removed = [...before].filter((id) => !now.has(id)).sort();

  const defaultMissing = !now.has(options.defaultModel);
  const fallback = options.fallback ?? [];
  const fallbackMissing = fallback.filter((id) => !now.has(id));
  const effectiveFallback = fallback.filter((id) => now.has(id));

  return {
    added,
    removed,
    defaultMissing,
    fallbackMissing,
    effectiveFallback,
    needsFallback: defaultMissing,
    blocked: defaultMissing && effectiveFallback.length === 0,
  };
}

export interface DriftNotification {
  kind: "model_drift";
  severity: "warning";
  titleRu: string;
  bodyRu: string;
  actionRequired: true;
  /** Стабильный id сущности: дедупликация уведомлений (§24). */
  entityType: "llm_model";
  entityId: string;
}

/**
 * Уведомление для владельца. Возвращается `null`, если дрейф безобиден:
 * модель по умолчанию на месте, а изменения каталога — просто новые модели.
 */
export function driftNotification(
  drift: CatalogDrift,
  options: CatalogDriftOptions,
): DriftNotification | null {
  if (!drift.needsFallback) return null;

  const parts = [`Модель «${options.defaultModel}» исчезла из каталога провайдера.`];
  if (drift.effectiveFallback.length > 0) {
    parts.push(`Задачи продолжат работу на замене: ${drift.effectiveFallback.join(", ")}.`);
  } else {
    parts.push("Замен в настройках нет — LLM-инструменты остановятся до выбора модели.");
  }
  if (drift.removed.length > 0) {
    parts.push(`Исчезли: ${drift.removed.join(", ")}.`);
  }
  if (drift.added.length > 0) {
    parts.push(`Появились: ${drift.added.join(", ")}.`);
  }

  return {
    kind: "model_drift",
    severity: "warning",
    titleRu: "Каталог LLM изменился",
    bodyRu: parts.join(" "),
    actionRequired: true,
    entityType: "llm_model",
    entityId: options.defaultModel,
  };
}

/**
 * Выбор модели для задачи: настройка, затем доступные замены, затем модель по
 * умолчанию. `null` — ни одна модель не доступна, задача должна честно упасть
 * в fact-only, а не угадывать имя.
 */
export function resolveModelChoice(
  preferred: string | null,
  drift: CatalogDrift,
  defaultModel: string,
): string | null {
  if (preferred !== null && !drift.removed.includes(preferred)) return preferred;
  if (drift.effectiveFallback.length > 0) return drift.effectiveFallback[0]!;
  if (!drift.defaultMissing) return defaultModel;
  return null;
}
