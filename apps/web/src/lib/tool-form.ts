import { z } from "zod";
import { getPipelineDescriptor, getTool } from "@seo/tools";
import type { FieldKind, FormField, RunFormSpec } from "./run-form-spec";

/**
 * Форма запуска инструмента/сценария строится из Zod-схемы (§15): один и тот же
 * источник правды, что и у валидации. Поля делятся на простые (input/select) и
 * «сложные» (JSON или строки-списки), чтобы не терять структуру.
 *
 * Модуль серверный (`@seo/tools` — node-only); клиентский компонент берёт типы
 * и конвертацию из `lib/run-form-spec.ts`.
 */

const LABELS: Record<string, string> = {
  projectId: "Проект",
  url: "URL страницы",
  urls: "URL (по одному в строке)",
  sitemapUrl: "URL sitemap",
  phrases: "Фразы (по одной в строке)",
  queries: "Запросы (по одному в строке)",
  prompts: "Промпты (по одному в строке)",
  seedPrompts: "Сид-промпты",
  semanticCore: "Семантическое ядро",
  region: "Регион (код Яндекса)",
  compareRegion: "Регион сравнения",
  device: "Устройство",
  engine: "Поисковик",
  engines: "Движки",
  method: "Метод сбора",
  serpMethod: "Метод SERP",
  limit: "Лимит страниц",
  depth: "Глубина",
  topDepth: "Глубина ТОП",
  topK: "Сколько фрагментов",
  periodDays: "Период, дней",
  windowDays: "Окно, дней",
  threshold: "Порог",
  count: "Количество",
  title: "Title",
  description: "Description",
  text: "Текст",
  html: "HTML",
  topic: "Тема",
  question: "Вопрос",
  brand: "Бренд",
  domain: "Домен",
  domains: "Домены (по одному в строке)",
  competitorDomain: "Домен конкурента",
  confirmDomain: "Подтвердите домен",
  ourUrl: "Наш URL",
  minusWords: "Минус-слова (по одному в строке)",
  freqType: "Тип частотности",
  provider: "Провайдер",
  source: "Источник",
  sources: "Источники",
  operation: "Операция",
  left: "Список A (по строке)",
  right: "Список B (по строке)",
  lemmatize: "Лемматизировать",
  caseSensitive: "Учитывать регистр",
  psl: "Считать домены по PSL",
  trim: "Обрезать пробелы",
  sortBy: "Сортировка",
  schedule: "Расписание",
  dryRun: "Dry-run (без записи)",
  generate: "Сгенерировать",
  includeSerpTop: "Включить ТОП SERP",
  includeSubdomains: "Включить поддомены",
  includeEvidence: "Включить evidence",
  checkHeaders: "Проверить заголовки",
  checkSsl: "Проверить SSL",
  checkIndex: "Проверить индексацию",
  checkMirrors: "Проверить зеркала",
  checkSubdomains: "Проверить поддомены",
  checkLlmsTxt: "Проверить llms.txt",
  compareWithCrawl: "Сравнить с краулом",
  collectWordstat: "Собрать Wordstat",
  useWordstat: "Использовать Wordstat",
  useSerpMedian: "Медиана по SERP",
  useLlmFallback: "LLM-fallback",
  saveAsSet: "Сохранить как набор",
  seedCrawl: "Засеять краулом",
  discover: "Искать конкурентов",
  expand: "Расширять подсказки",
  dropStopwords: "Убрать стоп-слова",
  fetchWithBotUa: "Запрос с UA бота",
  followRedirects: "Следовать редиректам",
  renderJs: "Рендерить JS",
  keywordSetId: "ID набора фраз",
  keywordSetName: "Имя набора",
  keywordIds: "ID фраз",
  keywordCount: "Фраз в наборе",
  promptSetId: "ID набора промптов",
  promptCount: "Промптов",
  name: "Название",
  kind: "Тип",
  categories: "Категории",
  checks: "Проверки",
  maxSubdomains: "Максимум поддоменов",
  shingleSize: "Размер шингла",
  language: "Язык",
  tone: "Тон",
  articleType: "Тип статьи",
  wordCount: "Объём, слов",
  llmModel: "Модель LLM",
  date: "Дата",
  folderPath: "Папка",
  files: "Файлы",
  runId: "ID запуска",
  urlGroupId: "ID группы URL",
  scope: "Scope",
  clustersMethod: "Метод кластеризации",
  template: "Шаблон",
  defaults: "Значения по умолчанию (JSON)",
  mapping: "Маппинг колонок (JSON)",
  metrics: "Метрики (JSON)",
  params: "Параметры (JSON)",
  pairs: "Пары (JSON)",
  filePath: "Файл логов AI-ботов (.log / .gz)",
};

const HINTS: Record<string, string> = {
  keywordSetId: "UUID набора из семантики проекта; смета считается по числу фраз",
  promptSetId: "UUID набора промптов нейро-мониторинга",
  region: "Код региона Яндекса: 213 — Москва, 2 — Санкт-Петербург, 65 — Новосибирск",
  method: "auto резолвится при постановке: для cloud нужен ключ Yandex Cloud",
  filePath:
    "Путь к файлу на сервере (nginx combined / Apache / Bitrix) или загрузите лог — путь подставится сам; до 100 МБ, .log или .gz",
};

interface JsonProperty {
  type?: string | string[];
  enum?: unknown[];
  items?: { type?: string };
  default?: unknown;
  description?: string;
}

function detectKind(prop: JsonProperty): FieldKind {
  const type = Array.isArray(prop.type) ? prop.type[0] : prop.type;
  if (Array.isArray(prop.enum)) return "enum";
  if (type === "boolean") return "boolean";
  if (type === "number" || type === "integer") return "number";
  if (type === "array") return prop.items?.type === "string" ? "lines" : "json";
  if (type === "object" || prop.items) return "json";
  return "string";
}

function defaultToText(value: unknown, kind: FieldKind): string {
  if (value === undefined || value === null) return "";
  if (kind === "lines" && Array.isArray(value)) return value.join("\n");
  if (kind === "json") return JSON.stringify(value, null, 2);
  if (typeof value === "boolean") return value ? "true" : "false";
  return String(value);
}

function fieldsFromSchema(schema: z.ZodType): { fields: FormField[]; acceptsProject: boolean } {
  const json = z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }) as {
    properties?: Record<string, JsonProperty>;
    required?: string[];
  };
  const required = new Set(json.required ?? []);
  const fields: FormField[] = [];
  let acceptsProject = false;

  for (const [name, prop] of Object.entries(json.properties ?? {})) {
    if (name === "projectId") {
      acceptsProject = true;
      continue;
    }
    const kind: FieldKind =
      // Патч v3.8.1 §5: поле файла логов AI-ботов рендерится с выбором файла.
      name === "filePath" ? "file" : detectKind(prop);
    const options = Array.isArray(prop.enum) ? prop.enum.map((value) => String(value)) : undefined;
    const hint = HINTS[name] ?? prop.description;
    fields.push({
      name,
      label: LABELS[name] ?? name,
      kind,
      required: required.has(name),
      defaultValue: defaultToText(prop.default, kind),
      ...(options ? { options } : {}),
      ...(hint ? { hint } : {}),
    });
  }

  return { fields, acceptsProject };
}

export function toolFormSpec(toolId: string): RunFormSpec {
  const tool = getTool(toolId);
  const { fields, acceptsProject } = fieldsFromSchema(tool.schema);
  return {
    kind: "tool",
    id: tool.id,
    titleRu: tool.titleRu,
    descriptionRu: tool.descriptionRu,
    fields,
    acceptsProject,
  };
}

export function pipelineFormSpec(templateId: string): RunFormSpec {
  const pipeline = getPipelineDescriptor(templateId);
  const { fields, acceptsProject } = fieldsFromSchema(pipeline.schema);
  return {
    kind: "pipeline",
    id: pipeline.id,
    titleRu: pipeline.titleRu,
    descriptionRu: pipeline.descriptionRu,
    fields,
    acceptsProject,
    steps: pipeline.stepIds.length,
    stepTitlesRu: pipeline.stepTitlesRu,
  };
}
