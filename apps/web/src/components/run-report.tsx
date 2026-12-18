import { humanizeKey } from "@/lib/run-jobs";

/**
 * Общий рендерер результатов инструментов: любой ключ манифеста, для которого
 * нет bespoke-секции, показывается читаемо — скаляры строками, массивы объектов
 * таблицами, вложенные структуры рекурсивно (глубже — JSON в <details>).
 */

/** Ключи, которые страница run detail уже рисует отдельными секциями. */
const HANDLED_KEYS = new Set([
  "serp",
  "neuroChecks",
  "neuroCheck",
  "neuroMetrics",
  "parserCanary",
  "neuroSessionHealth",
  "aiBotLogs",
  "cannibalization",
  "pageDrift",
]);

/** Служебные ключи манифеста — не результаты, в UI не показываем. */
const SKIP_KEYS = new Set([
  "creditDate",
  "pipelinePlan",
  "serpMethod",
  "neuroEngine",
  "sessionId",
]);

const SECTION_TITLES: Record<string, string> = {
  inputParams: "Параметры запуска",
  region: "Регион",
  textAnalysis: "Анализ текста",
  zoneRelevance: "Релевантность зон",
  metatags: "Мета-теги",
  seoTags: "SEO-теги",
  techChecks: "Технические проверки",
  siteStructure: "Структура сайта",
  sitemap: "Sitemap",
  auditDiff: "Диф аудита",
  topics: "Темы",
  growthAdvice: "Советы по росту",
  filters: "Фильтры",
  indexCheck: "Индексация: проверка",
  indexSubmit: "Индексация: отправка",
  competitors: "Конкуренты",
  queryAnalysis: "Анализ запросов",
  optimizationScore: "Скоринг оптимизации",
  llm: "LLM-разбор",
  content: "Контент",
  contentArtifacts: "Артефакты контента",
  speller: "Орфография",
  languagetool: "LanguageTool",
  generators: "Генераторы файлов",
  psiBulk: "PageSpeed Insights",
  mirrors: "Зеркала",
  subdomains: "Поддомены",
  aiBotAccess: "Доступ AI-ботов",
  nearDuplicateAudit: "Околодубли",
  imageCover: "Обложки изображений",
  clusterByTop: "Кластеризация по ТОП",
  competitorSemantics: "Семантика конкурентов",
  semanticSimilarity: "Семантическая близость",
  serpMetrics: "Метрики SERP",
  listOps: "Операции со списками",
  lemmaGroup: "Группировка лемм",
  domainFacts: "Факты о домене",
  evidenceGc: "Очистка evidence",
  urlGroup: "Группа URL",
  projectEvent: "Событие проекта",
  scoreRefresh: "Обновление оценок",
  htmlEditor: "HTML-редактор",
  copywritingBrief: "Бриф копирайтинга",
  trafficSync: "Синхронизация трафика",
  webmasterLinks: "Ссылки Вебмастера",
  regionBinding: "Привязка региона",
  webmasterQueries: "Запросы Вебмастера",
  integrations: "Интеграции",
  monitoring: "Снимок мониторинга",
  quickAuditInsights: "Инсайты аудита",
  chat: "Ответ ассистента",
  suggest: "Подсказки поиска",
  genericImport: "Импорт",
  topvisorImport: "Импорт TopVisor",
  embeddingBuild: "Векторные подписи",
  projectDelete: "Удаление проекта",
  projectExport: "Экспорт проекта",
  todo: "Задачи TO DO",
  kpi: "KPI",
  sourceGap: "Пробелы в источниках ИИ-ответов",
  aiReferrals: "Трафик из ИИ-ассистентов",
  actionImpact: "Эффект действий проекта",
  promptResearch: "Промпты для GEO",
  brandPerception: "Восприятие бренда",
  backlinks: "Ссылочный профиль",
};

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function scalarText(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "boolean") return value ? "да" : "нет";
  if (typeof value === "number") return Number.isInteger(value) ? String(value) : value.toFixed(2);
  if (typeof value === "string") return value;
  return JSON.stringify(value);
}

function cellText(value: unknown): string {
  const text = scalarText(value);
  return text.length > 140 ? `${text.slice(0, 140)}…` : text;
}

const MAX_TABLE_ROWS = 25;
const MAX_COLUMNS = 6;

function ObjectTable({ rows }: { rows: Record<string, unknown>[] }) {
  const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))].slice(0, MAX_COLUMNS);
  if (columns.length === 0) return null;
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[480px] text-left text-sm">
        <thead>
          <tr className="border-b border-border text-xs uppercase text-muted-foreground">
            {columns.map((col) => (
              <th key={col} className="py-2 pr-4 font-medium">
                {humanizeKey(col)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.slice(0, MAX_TABLE_ROWS).map((row, index) => (
            <tr key={index} className="border-b border-border last:border-0">
              {columns.map((col) => (
                <td key={col} className="max-w-[260px] truncate py-1.5 pr-4 text-foreground/90" title={cellText(row[col])}>
                  {cellText(row[col])}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length > MAX_TABLE_ROWS && (
        <p className="mt-1 text-xs text-muted-foreground">Показано {MAX_TABLE_ROWS} из {rows.length}</p>
      )}
    </div>
  );
}

function JsonDetails({ value, label }: { value: unknown; label: string }) {
  return (
    <details className="mt-1">
      <summary className="cursor-pointer text-xs text-muted-foreground hover:text-foreground">
        {label} (JSON)
      </summary>
      <pre className="mt-1 max-h-72 overflow-auto rounded-md bg-muted p-2 text-xs text-foreground/80">
        {JSON.stringify(value, null, 2)}
      </pre>
    </details>
  );
}

function ValueNode({ value, depth = 0 }: { value: unknown; depth?: number }) {
  if (value === null || value === undefined) return null;

  if (Array.isArray(value)) {
    if (value.length === 0) return <p className="text-sm text-muted-foreground">—</p>;
    const allObjects = value.every((item) => isObject(item));
    if (allObjects) {
      return <ObjectTable rows={value as Record<string, unknown>[]} />;
    }
    const allScalars = value.every((item) => !isObject(item) && !Array.isArray(item));
    if (allScalars) {
      return (
        <ul className="list-disc space-y-0.5 pl-5 text-sm text-foreground/85">
          {value.slice(0, 30).map((item, index) => (
            <li key={index}>{cellText(item)}</li>
          ))}
        </ul>
      );
    }
    if (depth >= 2) return <JsonDetails value={value} label="Данные" />;
    return (
      <div className="space-y-2">
        {value.map((item, index) => (
          <div key={index} className="border-l-2 border-border pl-3">
            <ValueNode value={item} depth={depth + 1} />
          </div>
        ))}
      </div>
    );
  }

  if (isObject(value)) {
    const entries = Object.entries(value);
    if (entries.length === 0) return <p className="text-sm text-muted-foreground">—</p>;
    const simple = entries.filter(([, v]) => !isObject(v) && !Array.isArray(v));
    const complex = entries.filter(([, v]) => isObject(v) || Array.isArray(v));
    return (
      <div className="space-y-2">
        {simple.length > 0 && (
          <dl className="grid grid-cols-[minmax(140px,220px)_1fr] gap-x-4 gap-y-1 text-sm">
            {simple.map(([key, v]) => (
              <div key={key} className="contents">
                <dt className="text-muted-foreground">{humanizeKey(key)}</dt>
                <dd className="break-words text-foreground/90">{scalarText(v)}</dd>
              </div>
            ))}
          </dl>
        )}
        {complex.map(([key, v]) => (
          <div key={key}>
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              {humanizeKey(key)}
            </p>
            <div className="mt-1">
              {depth >= 2 ? <JsonDetails value={v} label={humanizeKey(key)} /> : <ValueNode value={v} depth={depth + 1} />}
            </div>
          </div>
        ))}
      </div>
    );
  }

  if (typeof value === "string" && value.length > 400) {
    return (
      <details>
        <summary className="cursor-pointer text-sm text-foreground/85">Текст ({value.length} симв.)</summary>
        <pre className="mt-1 max-h-80 overflow-auto whitespace-pre-wrap rounded-md bg-muted p-2 text-xs text-foreground/80">
          {value}
        </pre>
      </details>
    );
  }

  return <p className="text-sm text-foreground/85">{scalarText(value)}</p>;
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mt-6 rounded-lg border border-border bg-card p-4 wrap-anywhere">
      <h2 className="text-base font-medium text-muted-foreground">{title}</h2>
      <div className="mt-3">{children}</div>
    </section>
  );
}

/** Рендерит все ключи манифеста, не покрытые bespoke-секциями страницы. */
export default function GenericManifestSections({
  manifest,
}: {
  manifest: Record<string, unknown>;
}) {
  const entries = Object.entries(manifest).filter(
    ([key, value]) =>
      !HANDLED_KEYS.has(key) &&
      !SKIP_KEYS.has(key) &&
      value !== null &&
      value !== undefined &&
      !(typeof value === "object" && !Array.isArray(value) && Object.keys(value as object).length === 0),
  );
  if (entries.length === 0) return null;
  return (
    <>
      {entries.map(([key, value]) => (
        <Section key={key} title={SECTION_TITLES[key] ?? humanizeKey(key)}>
          <ValueNode value={value} />
        </Section>
      ))}
    </>
  );
}
