/**
 * Контракт формы запуска и преобразование значений — **без** серверных
 * зависимостей: этот модуль импортирует и клиентский компонент, и серверная
 * страница (схемы читаются в `lib/tool-form.ts`).
 */

export type FieldKind = "string" | "number" | "boolean" | "enum" | "lines" | "json" | "file";

export interface FormField {
  name: string;
  label: string;
  kind: FieldKind;
  required: boolean;
  /** Значение по умолчанию, приведённое к строке для input/textarea. */
  defaultValue: string;
  options?: string[];
  hint?: string;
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

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Значения формы → вход инструмента. Строки-списки режутся по переводу строки,
 * JSON разбирается, числа приводятся к number. Пустые необязательные поля
 * опускаются, чтобы сработали defaults схемы.
 */
export function formValuesToInput(
  spec: RunFormSpec,
  values: Record<string, string>,
  projectId: string | null,
): { input: Record<string, unknown>; issues: string[] } {
  const input: Record<string, unknown> = {};
  const issues: string[] = [];
  if (spec.acceptsProject && projectId) input.projectId = projectId;

  for (const field of spec.fields) {
    const raw = values[field.name] ?? "";
    const empty = raw.trim() === "";
    if (empty) {
      if (field.required) issues.push(`${field.label}: обязательное поле`);
      continue;
    }
    switch (field.kind) {
      case "boolean":
        input[field.name] = raw === "true";
        break;
      case "file":
        // Файл логов: путь на сервере (подставляется загрузкой или вводится вручную).
        input[field.name] = raw;
        break;
      case "number": {
        const parsed = Number(raw);
        if (!Number.isFinite(parsed)) issues.push(`${field.label}: нужно число`);
        else input[field.name] = parsed;
        break;
      }
      case "lines":
        input[field.name] = raw
          .split("\n")
          .map((line) => line.trim())
          .filter((line) => line.length > 0);
        break;
      case "json":
        try {
          const parsed: unknown = JSON.parse(raw);
          if (!isObject(parsed) && !Array.isArray(parsed)) {
            issues.push(`${field.label}: ожидается JSON-объект или массив`);
          } else {
            input[field.name] = parsed;
          }
        } catch {
          issues.push(`${field.label}: некорректный JSON`);
        }
        break;
      default:
        input[field.name] = raw;
    }
  }

  return { input, issues };
}
