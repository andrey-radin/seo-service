/**
 * Контракт формы запуска и преобразование значений — **без** серверных
 * зависимостей: этот модуль импортирует и клиентский компонент, и серверная
 * страница (схемы читаются в `lib/tool-form.ts`).
 */

export type FieldKind =
  | "string"
  | "number"
  | "boolean"
  | "enum"
  | "lines"
  | "json"
  /** Регионы (чек-боксы) — по одному запуску на регион. */
  | "regions"
  /** Один регион из справочника (выпадающий список с названиями). */
  | "regionSelect"
  /** Набор фраз проекта (выпадающий список из семантики). */
  | "keywordSet"
  /** Набор промптов проекта (выпадающий список нейро-мониторинга). */
  | "promptSet"
  /** Массив значений enum (чек-боксы). */
  | "multiEnum"
  /** Один загруженный файл проекта: сохраняет raw importFileId. */
  | "importFile"
  /** Файл(ы) импорта: пикер загружает через /api/import-files и ставит importFileId. */
  | "importFiles";

export interface FormField {
  name: string;
  label: string;
  kind: FieldKind;
  required: boolean;
  /** Значение по умолчанию, приведённое к строке для input/textarea. */
  defaultValue: string;
  options?: string[];
  /** Человекочитаемые подписи значений enum (значение → подпись). */
  optionLabels?: Record<string, string>;
  hint?: string;
  /** Поле-набор зависит от выбранного проекта: без проекта показываем подсказку. */
  requiresProject?: boolean;
}

export interface RunFormSpec {
  kind: "tool" | "pipeline";
  id: string;
  titleRu: string;
  descriptionRu: string;
  fields: FormField[];
  /** Схема содержит projectId — показываем выбор проекта. */
  acceptsProject: boolean;
  steps?: number;
  stepTitlesRu?: Record<string, string>;
}

export interface RunFormProject {
  id: string;
  name: string;
  domain: string;
  /** Регионы проекта (коды) — для предвыбора в поле региона. */
  regions: string[];
}

export interface RegionChoice {
  code: string;
  name: string;
}

export interface KeywordSetChoice {
  id: string;
  name: string;
  keywordCount: number;
}

export interface PromptSetChoice {
  id: string;
  name: string;
  promptCount: number;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function splitList(raw: string): string[] {
  return raw
    .split(/[\n,;]+/)
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
}

/**
 * Значения формы → вход(ы) инструмента. Строки-списки режутся по переводу
 * строки, JSON разбирается, числа приводятся к number, массивы enum — по
 * запятой. Если выбрано несколько регионов, возвращается по одному входу
 * на регион (бэкенд принимает один регион на запуск).
 */
export function formValuesToInputs(
  spec: RunFormSpec,
  values: Record<string, string>,
  projectId: string | null,
): { inputs: Record<string, unknown>[]; issues: string[] } {
  const base: Record<string, unknown> = {};
  const issues: string[] = [];
  if (spec.acceptsProject && projectId) base.projectId = projectId;

  let regionFieldName: string | null = null;
  let regionCodes: string[] = [];

  for (const field of spec.fields) {
    const raw = values[field.name] ?? "";
    const empty = raw.trim() === "";

    // Регион(ы): копим коды и раскрываем в отдельные входы в конце.
    if (field.kind === "regions") {
      const codes = splitList(raw);
      if (codes.length === 0) {
        if (field.required) issues.push(`${field.label}: выберите хотя бы один регион`);
        continue;
      }
      regionFieldName = field.name;
      regionCodes = codes;
      continue;
    }

    if (empty) {
      if (field.required) issues.push(`${field.label}: обязательное поле`);
      continue;
    }

    switch (field.kind) {
      case "boolean":
        base[field.name] = raw === "true";
        break;
      case "importFile":
      case "keywordSet":
      case "promptSet":
      case "regionSelect":
        base[field.name] = raw;
        break;
      case "number": {
        const parsed = Number(raw.replace(",", "."));
        if (!Number.isFinite(parsed)) issues.push(`${field.label}: нужно число`);
        else base[field.name] = parsed;
        break;
      }
      case "lines":
        base[field.name] = splitList(raw);
        break;
      case "multiEnum":
        base[field.name] = splitList(raw);
        break;
      case "json":
      case "importFiles":
        try {
          const parsed: unknown = JSON.parse(raw);
          if (!isObject(parsed) && !Array.isArray(parsed)) {
            issues.push(`${field.label}: ожидается JSON-объект или массив`);
          } else {
            base[field.name] = parsed;
          }
        } catch {
          issues.push(`${field.label}: некорректный JSON`);
        }
        break;
      default:
        base[field.name] = raw;
    }
  }

  if (issues.length > 0) return { inputs: [], issues };

  if (regionFieldName && regionCodes.length > 1) {
    return {
      inputs: regionCodes.map((code) => ({ ...base, [regionFieldName as string]: code })),
      issues: [],
    };
  }
  if (regionFieldName && regionCodes.length === 1) {
    base[regionFieldName] = regionCodes[0];
  }
  return { inputs: [base], issues: [] };
}
