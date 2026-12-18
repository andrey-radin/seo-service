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
  region: "Регионы",
  compareRegion: "Регион для сравнения",
  device: "Устройство",
  engine: "Поисковик",
  engines: "Нейросети",
  method: "Способ сбора",
  serpMethod: "Способ получения выдачи",
  limit: "Сколько страниц обходить",
  depth: "Глубина выдачи",
  topDepth: "Глубина ТОП",
  topK: "Сколько фрагментов",
  periodDays: "Период, дней",
  windowDays: "Окно анализа, дней",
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
  provider: "Источник частотности",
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
  dryRun: "Пробный прогон без записи",
  generate: "Сгенерировать",
  includeSerpTop: "Включить ТОП выдачи",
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
  useSerpMedian: "Медиана по выдаче",
  useLlmFallback: "LLM-фолбэк",
  saveAsSet: "Сохранить как набор фраз",
  discover: "Искать конкурентов",
  expand: "Расширять подсказки",
  dropStopwords: "Убрать стоп-слова",
  fetchWithBotUa: "Запрос с User-Agent бота",
  followRedirects: "Следовать редиректам",
  renderJs: "Рендерить JavaScript",
  keywordSetId: "Набор фраз",
  keywordSetName: "Имя набора",
  keywordIds: "Фразы набора",
  keywordCount: "Фраз в наборе (для сметы)",
  promptSetId: "Набор промптов",
  promptCount: "Промптов в наборе (для сметы)",
  name: "Название",
  kind: "Тип",
  categories: "Категории аудита",
  checks: "Какие проверки выполнить",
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
  scope: "Что анализировать",
  clustersMethod: "Метод кластеризации",
  template: "Шаблон",
  defaults: "Значения по умолчанию (JSON)",
  mapping: "Маппинг колонок (JSON)",
  metrics: "Метрики (JSON)",
  params: "Параметры (JSON)",
  pairs: "Пары «URL + запрос» (JSON)",
  importFileId: "Файл логов AI-ботов (.log / .gz)",
  strategy: "Стратегия PageSpeed",
  fromCrawl: "Брать страницы из краула",
  crawlLimit: "Сколько страниц из краула",
  lang: "Язык проверки",
  channel: "Канал отправки",
  duplicateMode: "При совпадении фраз",
  maxBytes: "Максимум HTML, байт",
  maxBlocking: "Максимум блокирующих ресурсов",
  maxTtfbMs: "Максимум TTFB, мс",
  maxExternal: "Максимум внешних ссылок",
};

const HINTS: Record<string, string> = {
  keywordSetId:
    "Выберите набор фраз из семантики проекта. Если наборов нет — сначала запустите «Семантику» или импорт.",
  promptSetId: "Выберите набор промптов проекта (нейро-мониторинг).",
  region:
    "Можно выбрать несколько регионов — на каждый создастся отдельный запуск. Коды подставляются автоматически.",
  compareRegion: "Необязательно: второй регион, чтобы сравнить выдачу.",
  keywordCount: "Заполняется автоматически по выбранному набору фраз.",
  promptCount: "Заполняется автоматически по выбранному набору промптов.",
  method: "«Авто» — система сама выберет доступный способ (облако или браузер).",
  serpMethod: "«Авто» — система сама выберет доступный способ получения выдачи.",
  provider: "«Авто» — частотность возьмётся из доступного источника.",
  device: "С какого устройства смотреть выдачу.",
  engine: "Поисковая система.",
  freqType: "«Базовая» — широкая частотность, «Точная» — в кавычках.",
  limit: "Сколько страниц сайта обойти максимум.",
  depth: "Сколько результатов выдачи анализировать.",
  topDepth: "Глубина ТОП, по которой считаются метрики.",
  scope: "Что сравнивать: весь домен, поддомены, папку или список URL.",
  schedule: "Как часто запускать автоматически.",
  renderJs: "Рендерить страницу в браузере: медленнее, но нужно для JS-сайтов.",
  checks: "Отметьте, что нужно проверить.",
  categories: "Отметьте категории аудита, которые включить.",
  importFileId:
    "Загрузите лог (nginx combined / Apache / Bitrix) в проект; до 50 МБ, .log или .gz. Серверные пути не принимаются.",
  pairs: 'JSON-массив пар: [{"url":"https://…","query":"…"}].',
  mapping: "JSON-объект соответствия колонок файла и полей системы.",
  defaults: "JSON со значениями по умолчанию для импорта.",
  metrics: "JSON с метриками.",
  params: "JSON с параметрами инструмента.",
  lang: "Язык, на котором проверять орфографию.",
  strategy: "Мобильная или десктопная стратегия замера.",
  fromCrawl: "Взять страницы из уже выполненного обхода сайта.",
  crawlLimit: "Сколько страниц взять из краула.",
  channel: "Куда отправлять URL на индексацию.",
  duplicateMode: "Что делать, если фраза уже есть в наборе.",
};

/** Человекочитаемые подписи значений enum (значение из схемы → подпись в UI). */
const OPTION_LABELS: Record<string, string> = {
  // устройство
  desktop: "Компьютер",
  mobile: "Мобильный",
  tablet: "Планшет",
  // поисковики / источники
  yandex: "Яндекс",
  google: "Google",
  alisa: "Алиса",
  gemini: "Gemini",
  chatgpt: "ChatGPT",
  claude: "Claude",
  perplexity: "Perplexity",
  deepseek: "DeepSeek",
  qwen: "Qwen",
  gigachat: "GigaChat",
  both: "Оба",
  // методы сбора
  auto: "Авто",
  cloud: "Облако",
  browser: "Браузер",
  agent: "Агент",
  // источники проверки индексации / интеграций
  gsc_inspection: "GSC Inspection",
  webmaster: "Яндекс Вебмастер",
  serp_site: "Через SERP (site:)",
  gsc: "Google Search Console",
  metrika: "Яндекс Метрика",
  // частотность
  base: "Базовая",
  phrase: "Фразовая",
  exact: "Точная",
  // списки
  keywords: "Фразы",
  urls: "URL",
  generic: "Строки",
  dedupe: "Убрать дубли",
  intersect: "Пересечение",
  difference: "Разность",
  compare: "Сравнение",
  normalize: "Нормализация",
  // лемматизация
  lemma: "По леммам",
  mask: "По маскам",
  // сортировка
  impressions: "Показы",
  clicks: "Клики",
  ctr: "CTR",
  position: "Позиция",
  // область анализа
  domain: "Домен",
  subdomain: "Поддомен",
  folder: "Папка",
  url_list: "Список URL",
  // кластеризация
  soft: "Мягкая",
  hard: "Жёсткая",
  // расписание
  daily: "Ежедневно",
  weekly: "Еженедельно",
  monthly: "Ежемесячно",
  // категории аудита
  a11y: "Доступность",
  perf: "Производительность",
  hreflang: "Hreflang",
  images: "Изображения",
  outlinks: "Исходящие ссылки",
  // проверки доменов
  domain_facts: "Свойства домена",
  mirrors: "Зеркала",
  ssl: "SSL",
  index: "Индексация",
  // генераторы
  robots: "robots.txt",
  sitemap: "sitemap.xml",
  jsonld: "JSON-LD",
  utm: "UTM-метки",
  snippet_preview: "Превью сниппета",
  // события проекта
  edit: "Правка",
  release: "Релиз",
  campaign: "Кампания",
  external: "Внешнее",
  todo_done: "TO DO выполнено",
  // язык
  ru: "Русский",
  en: "Английский",
  "ru,en": "Русский и английский",
  // импорт
  skip: "Пропускать",
  update: "Обновлять",
  // каналы индексации
  indexnow: "IndexNow",
};

/** Поля, которые не показываем обычному пользователю (служебные/неиспользуемые). */
const HIDDEN_FIELDS = new Set(["seedCrawl"]);

/** Переопределение вида поля по имени (не выводится из типа схемы). */
const KIND_OVERRIDES: Record<string, FieldKind> = {
  region: "regions",
  compareRegion: "regionSelect",
  keywordSetId: "keywordSet",
  promptSetId: "promptSet",
  importFileId: "importFile",
  files: "importFiles",
};

interface JsonProperty {
  type?: string | string[];
  enum?: unknown[];
  items?: { type?: string; enum?: unknown[] };
  default?: unknown;
  description?: string;
}

function detectKind(prop: JsonProperty): FieldKind {
  const type = Array.isArray(prop.type) ? prop.type[0] : prop.type;
  if (Array.isArray(prop.enum)) return "enum";
  if (type === "boolean") return "boolean";
  if (type === "number" || type === "integer") return "number";
  if (type === "array") {
    // Массив enum (проверки/категории) — чек-боксы, а не текстовое поле.
    if (Array.isArray(prop.items?.enum)) return "multiEnum";
    return prop.items?.type === "string" ? "lines" : "json";
  }
  if (type === "object" || prop.items) return "json";
  return "string";
}

function defaultToText(value: unknown, kind: FieldKind): string {
  if (value === undefined || value === null) return "";
  if ((kind === "lines" || kind === "multiEnum") && Array.isArray(value)) {
    return value.join("\n");
  }
  if (kind === "json") return JSON.stringify(value, null, 2);
  if (typeof value === "boolean") return value ? "true" : "false";
  return String(value);
}

function optionLabelsFor(options: string[]): Record<string, string> {
  return Object.fromEntries(options.map((value) => [value, OPTION_LABELS[value] ?? value]));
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
    if (HIDDEN_FIELDS.has(name)) continue;

    const kind: FieldKind = KIND_OVERRIDES[name] ?? detectKind(prop);
    const enumValues = kind === "multiEnum" ? prop.items?.enum : prop.enum;
    const options = Array.isArray(enumValues) ? enumValues.map((value) => String(value)) : undefined;
    const hint = HINTS[name] ?? prop.description;
    const requiresProject =
      kind === "keywordSet" || kind === "promptSet" || kind === "importFile";

    fields.push({
      name,
      label: LABELS[name] ?? name,
      kind,
      required: required.has(name),
      defaultValue: defaultToText(prop.default, kind),
      ...(options ? { options } : {}),
      ...(options ? { optionLabels: optionLabelsFor(options) } : {}),
      ...(hint ? { hint } : {}),
      ...(requiresProject ? { requiresProject } : {}),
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
