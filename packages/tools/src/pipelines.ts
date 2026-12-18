import { z } from "zod";
import { contentProduceInputSchema, contentReleaseInputSchema } from "@seo/content";
import {
  creditsFor,
  frozenPipelinePlanSchema,
  unitSpecSchema,
  uuidSchema,
  type CollectionMethod,
  type FrozenPipelinePlan,
  type JobKind,
  type LaneContextInput,
  type UnitSpecInput,
} from "@seo/shared";
import {
  depthSchema,
  deviceSchema,
  limitSchema,
  methodSchema,
  neuroEngineSchema,
  NEURO_ENGINE_LIMIT,
  phrasesSchema,
  regionSchema,
  serpEngineSchema,
} from "./schemas";
import type { ToolBuildContext, ToolTier, ToolUnitDraft } from "./types";

/**
 * Пайплайн-шаблоны сценариев (§16.1).
 *
 * Шаблон — метаданные, а не job: `pipeline_orchestrator` ставит по ОДНОЙ unit-джобе
 * на шаг (fan-out внутри шаблона запрещён, §28.53). Шаги перечисляют зависимости
 * по `stepId`; при сборке плана они превращаются в индексы `depends_on`.
 *
 * Резерв общий per-run: смета плана = сумма смет шагов, отмена каскадная.
 */

export type PipelineId =
  | "quick_audit"
  | "full_diagnostics"
  | "monitoring"
  | "neuro_monitoring"
  | "competitors"
  | "semantics"
  | "seo_tags_by_query"
  | "content_produce"
  | "content_release"
  | "digest_weekly";

// ---------------------------------------------------------------------------
// Входы сценариев. Совпадают со схемами инструментов-обёрток (t1/t2), чтобы
// форма, смета и запуск использовали одно определение.
// ---------------------------------------------------------------------------

export const quickAuditInputSchema = z.object({
  projectId: uuidSchema.optional(),
  url: z.url().max(2048),
  limit: limitSchema(100, 500).default(300),
  region: regionSchema,
  renderJs: z.boolean().default(false),
});

export const fullDiagnosticsInputSchema = z.object({
  projectId: uuidSchema,
  url: z.url().max(2048),
  limit: limitSchema(500, 20_000).default(5000),
  region: regionSchema,
  renderJs: z.boolean().default(false),
});

export const monitoringInputSchema = z.object({
  projectId: uuidSchema,
  schedule: z.enum(["daily", "weekly", "monthly"]).default("weekly"),
  periodDays: limitSchema(1, 365).default(28),
  region: regionSchema,
  device: deviceSchema,
  engine: serpEngineSchema.default("yandex"),
  method: methodSchema.default("auto"),
  /** Количество отслеживаемых фраз на момент постановки (для сметы SERP). */
  keywordCount: limitSchema(0, 50_000).default(0),
});

export const neuroMonitoringInputSchema = z.object({
  projectId: uuidSchema,
  promptSetId: uuidSchema,
  /** Количество промптов в наборе на момент постановки (для сметы проверок). */
  promptCount: limitSchema(1, 500).default(10),
  engines: z.array(neuroEngineSchema).min(1).max(NEURO_ENGINE_LIMIT),
  schedule: z.enum(["daily", "weekly", "monthly"]).default("weekly"),
  region: regionSchema,
  /** Серия повторов промпта за один прогон (1–25); серии копятся по расписанию. */
  repeats: limitSchema(1, 25).default(1),
});

export const digestWeeklyInputSchema = z.object({
  projectId: uuidSchema,
});

export const competitorsInputSchema = z.object({
  projectId: uuidSchema,
  keywordSetId: uuidSchema.optional(),
  /** Количество фраз для discovery-снимка (для сметы SERP). */
  keywordCount: limitSchema(0, 100_000).default(0),
  region: regionSchema,
  device: deviceSchema,
  engine: serpEngineSchema.default("yandex"),
  method: methodSchema.default("auto"),
  depth: depthSchema(10, 50).default(10),
  seedCrawl: z.boolean().default(false),
});

export const semanticsInputSchema = z.object({
  projectId: uuidSchema.optional(),
  phrases: phrasesSchema(1000),
  region: regionSchema,
  includeSerpTop: z.boolean().default(false),
  clustersMethod: z.enum(["soft", "hard"]).default("soft"),
});

export const seoTagsByQueryInputSchema = z.object({
  projectId: uuidSchema,
  queries: phrasesSchema(50),
  ownUrls: z.array(z.url().max(2048)).max(100).optional(),
  region: regionSchema,
  device: deviceSchema,
  engine: serpEngineSchema.default("yandex"),
  method: methodSchema.default("auto"),
  depth: depthSchema(10, 100).default(10),
});

/** Единый контракт API, tool-card и frozen pipeline: refresh не теряет lineage. */
export { contentProduceInputSchema, contentReleaseInputSchema };

// ---------------------------------------------------------------------------
// Шаги
// ---------------------------------------------------------------------------

export interface PipelineStepDefinition<I> {
  /** Стабильный id шага внутри шаблона; используется в depends_on. */
  stepId: string;
  /** Порядок выполнения (зависимости обязаны иметь меньший order). */
  order: number;
  /** kind unit-джобы (§6); для операций publish/rollback может зависеть от входа. */
  kind: JobKind | ((input: I) => JobKind);
  /** Инструмент/карточка, которой принадлежит шаг (для UI и трассировки). */
  toolId: string;
  dependsOn: readonly string[];
  /** Шаг можно выключить входом сценария (например, опциональный ТОП). */
  enabled?: (input: I) => boolean;
  /** Ровно одна unit-джоба: fan-out внутри шаблона запрещён (§28.53). */
  build: (input: I, ctx: ToolBuildContext) => ToolUnitDraft;
}

export interface BuiltPipelineStep {
  stepId: string;
  order: number;
  kind: JobKind;
  toolId: string;
  dependsOn: string[];
  unit: ToolUnitDraft;
}

export interface PipelineDescriptor {
  id: PipelineId;
  /** Карточка ТЗ, из которой собран сценарий. */
  specId: string;
  titleRu: string;
  /** Человекочитаемое описание для UI: что делает сценарий и что вы получите. */
  descriptionRu: string;
  tier: ToolTier;
  schema: z.ZodType;
  /** Все шаги шаблона, включая выключаемые входом. */
  stepIds: readonly string[];
  /** Человекочитаемые подписи шагов (для детальной страницы сценария). */
  stepTitlesRu?: Record<string, string>;
  buildSteps: (rawInput: unknown, ctx: ToolBuildContext) => BuiltPipelineStep[];
}

export class PipelineNotFoundError extends Error {
  constructor(templateId: string) {
    super(`Unknown pipeline template: ${templateId}`);
    this.name = "PipelineNotFoundError";
  }
}

export class PipelineInputError extends Error {
  constructor(
    readonly templateId: string,
    readonly issues: string[],
  ) {
    super(`Invalid input for pipeline ${templateId}: ${issues.join("; ")}`);
    this.name = "PipelineInputError";
  }
}

interface PipelineTemplateDefinition<S extends z.ZodType> {
  id: PipelineId;
  specId: string;
  titleRu: string;
  descriptionRu: string;
  tier: ToolTier;
  schema: S;
  stepTitlesRu?: Record<string, string>;
  steps: readonly PipelineStepDefinition<z.output<S>>[];
}

export function definePipeline<S extends z.ZodType>(
  definition: PipelineTemplateDefinition<S>,
): PipelineDescriptor {
  return {
    id: definition.id,
    specId: definition.specId,
    titleRu: definition.titleRu,
    descriptionRu: definition.descriptionRu,
    tier: definition.tier,
    schema: definition.schema,
    stepIds: definition.steps.map((step) => step.stepId),
    stepTitlesRu: definition.stepTitlesRu,
    buildSteps(rawInput, ctx) {
      const parsed = definition.schema.safeParse(rawInput);
      if (!parsed.success) {
        throw new PipelineInputError(
          definition.id,
          parsed.error.issues.map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`),
        );
      }
      const input = parsed.data as z.output<S>;
      const steps: BuiltPipelineStep[] = [];
      for (const step of definition.steps) {
        if (step.enabled && !step.enabled(input)) continue;
        const unit = step.build(input, ctx);
        steps.push({
          stepId: step.stepId,
          order: step.order,
          kind: typeof step.kind === "function" ? step.kind(input) : step.kind,
          toolId: step.toolId,
          dependsOn: [...step.dependsOn],
          unit,
        });
      }
      return steps.sort((left, right) => left.order - right.order);
    },
  };
}

// ---------------------------------------------------------------------------
// Хелперы сметы/маршрутизации
// ---------------------------------------------------------------------------

const serpUnits = (depth: number): number => Math.max(1, Math.ceil(depth / 10));

const serpCost = (queries: number, depth: number): number =>
  queries === 0 ? 0 : creditsFor("serp.query", queries * serpUnits(depth));

/** method=auto не резолвится здесь: orchestrator подставляет метод запуска (§28.38). */
const serpLane = (
  requested: CollectionMethod | undefined,
  ctx: ToolBuildContext,
): LaneContextInput => {
  if (requested === "cloud" || requested === "browser") return { method: requested };
  return ctx.method ? { method: ctx.method } : {};
};

/** Шаг без кредитной стоимости (по evidence или с data-зависимым объёмом). */
const zero = (kind: JobKind, payload: Record<string, unknown>): ToolUnitDraft => ({
  payload,
  kind,
  laneContext: {},
  costEstimate: 0,
});

// ---------------------------------------------------------------------------
// Шаблоны
// ---------------------------------------------------------------------------

const quickAudit = definePipeline({
  id: "quick_audit",
  specId: "F-T1-14",
  titleRu: "Быстрый аудит",
  descriptionRu:
    "Быстрый прогон по сайту: обход 100–500 страниц, проверка sitemap и базового набора SEO-правил. На выходе — сводка со скором здоровья и списком проблем. Подходит для первичной оценки перед большой диагностикой.",
  tier: "T1",
  schema: quickAuditInputSchema,
  stepTitlesRu: {
    crawl: "Обход сайта (краулер)",
    sitemap: "Проверка XML-sitemap",
    todo: "Центр SEO-действий",
    report: "Сборка отчёта",
  },
  steps: [
    {
      stepId: "crawl",
      order: 10,
      kind: "crawl",
      toolId: "crawl",
      dependsOn: [],
      build(input, ctx) {
        return {
          kind: "crawl",
          payload: {
            mode: "quick_audit",
            projectId: input.projectId ?? ctx.projectId,
            url: input.url,
            limit: input.limit,
            region: input.region,
            ...(input.renderJs ? { renderJs: true } : {}),
          },
          laneContext: input.renderJs ? { renderJs: true } : {},
          costEstimate: creditsFor("crawl.page", input.limit),
        };
      },
    },
    {
      stepId: "sitemap",
      order: 20,
      kind: "tool_run",
      toolId: "sitemap_audit",
      dependsOn: ["crawl"],
      build(input) {
        return zero("tool_run", {
          toolId: "sitemap_audit",
          projectId: input.projectId ?? null,
          discover: true,
          compareWithCrawl: true,
        });
      },
    },
    {
      stepId: "todo",
      order: 25,
      kind: "tool_run",
      toolId: "todo_build",
      dependsOn: ["crawl", "sitemap"],
      build(input, ctx) {
        return zero("tool_run", {
          toolId: "todo_build",
          projectId: input.projectId ?? ctx.projectId ?? null,
        });
      },
    },
    {
      stepId: "report",
      order: 30,
      kind: "report_render",
      toolId: "report_render",
      dependsOn: ["crawl", "sitemap", "todo"],
      build(input) {
        return {
          kind: "report_render",
          payload: { reportKind: "quick_audit", projectId: input.projectId ?? null },
          laneContext: {},
          costEstimate: 0,
        };
      },
    },
  ],
});

/**
 * F-T2-14 «Полная диагностика» (§16.1): все producers findings завершаются до
 * scores/LLM/TODO. Optional-источники (интеграции, PSI, extra audit, filters)
 * сами записывают явный unavailable/partial; зависимости не позволяют скрыть
 * их завершение более поздним агрегатом.
 */
const FULL_DIAGNOSTICS_FINDINGS_STEPS = [
  "crawl",
  "sitemap",
  "checks",
  "integrations",
  "psi_top",
  "extra_audit",
  "filters",
] as const;

const fullDiagnostics = definePipeline({
  id: "full_diagnostics",
  specId: "F-T2-14",
  titleRu: "Полная диагностика",
  descriptionRu:
    "Глубокий аудит сайта: краулер, все технические проверки, sitemap, интеграции, PageSpeed по топу, скоринг, LLM-разбор результатов, TO DO-список и полный отчёт. Один прогон — полная картина здоровья сайта.",
  tier: "T2",
  schema: fullDiagnosticsInputSchema,
  stepTitlesRu: {
    crawl: "Обход сайта (краулер)",
    sitemap: "Проверка XML-sitemap",
    checks: "Технические проверки",
    integrations: "Интеграции (Вебмастер/GSC)",
    psi_top: "PageSpeed по топ-страницам",
    extra_audit: "Дополнительные аудит-категории",
    filters: "Проверка фильтров Яндекса",
    scores: "Пересчёт скоров",
    llm: "LLM-разбор результатов",
    todo: "Формирование TO DO",
    report: "Сборка отчёта",
  },
  steps: [
    {
      stepId: "crawl",
      order: 10,
      kind: "crawl",
      toolId: "crawl",
      dependsOn: [],
      build(input) {
        return {
          kind: "crawl",
          payload: {
            mode: "full_diagnostics",
            projectId: input.projectId,
            url: input.url,
            limit: input.limit,
            region: input.region,
            ...(input.renderJs ? { renderJs: true } : {}),
          },
          laneContext: input.renderJs ? { renderJs: true } : {},
          costEstimate: creditsFor("crawl.page", input.limit),
        };
      },
    },
    {
      stepId: "sitemap",
      order: 20,
      kind: "tool_run",
      toolId: "sitemap_audit",
      dependsOn: ["crawl"],
      build(input) {
        return zero("tool_run", {
          toolId: "sitemap_audit",
          projectId: input.projectId,
          discover: true,
          compareWithCrawl: true,
        });
      },
    },
    {
      stepId: "checks",
      order: 30,
      kind: "checks",
      toolId: "tech_checks",
      dependsOn: ["crawl"],
      build(input) {
        return zero("checks", {
          mode: "tech_checks",
          projectId: input.projectId,
          fromCrawl: true,
        });
      },
    },
    {
      stepId: "integrations",
      order: 40,
      kind: "integration_sync",
      toolId: "integrations",
      dependsOn: ["crawl"],
      build(input) {
        return zero("integration_sync", {
          target: "full_diagnostics",
          projectId: input.projectId,
          optional: true,
        });
      },
    },
    {
      // F-T2-22: PSI по топ-страницам краула (0.5 кредита/URL, лимит 10).
      stepId: "psi_top",
      order: 45,
      kind: "psi_bulk",
      toolId: "psi_bulk",
      dependsOn: ["crawl"],
      build(input) {
        return {
          kind: "psi_bulk",
          payload: {
            projectId: input.projectId,
            strategy: "mobile",
            fromCrawl: true,
            crawlLimit: 10,
            optional: true,
          },
          laneContext: {},
          costEstimate: creditsFor("psi.url", 10),
        };
      },
    },
    {
      stepId: "extra_audit",
      order: 50,
      kind: "extra_audit",
      toolId: "extra_audit_categories",
      dependsOn: ["crawl"],
      build(input) {
        return zero("extra_audit", {
          projectId: input.projectId,
          categories: ["a11y", "perf", "hreflang", "images", "outlinks", "social"],
          optional: true,
        });
      },
    },
    {
      stepId: "filters",
      order: 55,
      kind: "filters_check",
      toolId: "yandex_filters",
      dependsOn: ["crawl"],
      build(input) {
        return zero("filters_check", {
          projectId: input.projectId,
          periodDays: 28,
          optional: true,
        });
      },
    },
    {
      stepId: "scores",
      order: 70,
      kind: "tool_run",
      toolId: "score_refresh",
      dependsOn: FULL_DIAGNOSTICS_FINDINGS_STEPS,
      build(input) {
        return zero("tool_run", {
          toolId: "score_refresh",
          projectId: input.projectId,
        });
      },
    },
    {
      stepId: "llm",
      order: 80,
      kind: "llm_interpret",
      toolId: "llm_interpret",
      dependsOn: [...FULL_DIAGNOSTICS_FINDINGS_STEPS, "scores"],
      build(input) {
        // Один логический вызов модели; объём страниц на смету не влияет.
        return {
          kind: "llm_interpret",
          payload: { projectId: input.projectId },
          laneContext: {},
          costEstimate: creditsFor("llm.call", 1),
        };
      },
    },
    {
      stepId: "todo",
      order: 90,
      kind: "tool_run",
      toolId: "todo_build",
      dependsOn: [...FULL_DIAGNOSTICS_FINDINGS_STEPS, "scores"],
      build(input) {
        return zero("tool_run", {
          toolId: "todo_build",
          projectId: input.projectId,
        });
      },
    },
    {
      stepId: "report",
      order: 100,
      kind: "report_render",
      toolId: "report_render",
      dependsOn: [...FULL_DIAGNOSTICS_FINDINGS_STEPS, "scores", "llm", "todo"],
      build(input) {
        return {
          kind: "report_render",
          payload: { reportKind: "full_diagnostics", projectId: input.projectId },
          laneContext: {},
          costEstimate: 0,
        };
      },
    },
  ],
});

const monitoring = definePipeline({
  id: "monitoring",
  specId: "F-T2-20",
  titleRu: "Мониторинг",
  descriptionRu:
    "Регулярный мониторинг проекта: позиции по фразам, индексация, фильтры Яндекса, трафик и внешние ссылки. На выходе — сводка с динамикой и XLSX-отчёт по периодам. Запускается по расписанию или вручную.",
  tier: "T2",
  schema: monitoringInputSchema,
  stepTitlesRu: {
    traffic: "Синхронизация трафика",
    positions: "Проверка позиций",
    index: "Проверка индексации",
    filters: "Проверка фильтров",
    links: "Внешние ссылки Вебмастера",
    aggregate: "Сборка сводки",
    report: "Сборка отчёта",
  },
  steps: [
    {
      stepId: "traffic",
      order: 10,
      kind: "integration_sync",
      toolId: "traffic_sync",
      dependsOn: [],
      build(input) {
        return zero("integration_sync", {
          target: "traffic",
          projectId: input.projectId,
          periodDays: input.periodDays,
        });
      },
    },
    {
      stepId: "positions",
      order: 20,
      kind: "serp_position_check",
      toolId: "serp_position_check",
      dependsOn: [],
      build(input, ctx) {
        return {
          kind: "serp_position_check",
          payload: {
            mode: "tracked_keywords",
            projectId: input.projectId,
            region: input.region,
            device: input.device,
            engine: input.engine,
            depth: 10,
            requestedMethod: input.method,
            /** F-T2-20: сценарий не падает, если SERP-источник недоступен — это деградация. */
            partialOk: true,
          },
          laneContext: serpLane(input.method, ctx),
          costEstimate: serpCost(input.keywordCount, 10),
        };
      },
    },
    {
      stepId: "index",
      order: 30,
      kind: "index_check",
      toolId: "index_check",
      dependsOn: [],
      build(input, ctx) {
        return {
          kind: "index_check",
          payload: {
            mode: "tracked_urls",
            projectId: input.projectId,
            source: "webmaster",
            costBasis: "runtime",
          },
          laneContext: ctx.method ? { method: ctx.method, indexCheckSource: "webmaster" } : { indexCheckSource: "webmaster" },
          costEstimate: 0,
        };
      },
    },
    {
      stepId: "filters",
      order: 40,
      kind: "filters_check",
      toolId: "yandex_filters",
      dependsOn: [],
      build(input) {
        return zero("filters_check", { projectId: input.projectId, periodDays: input.periodDays });
      },
    },
    {
      // F-T2-23: срез внешних ссылок Вебмастера (без OAuth — честный отказ).
      stepId: "links",
      order: 45,
      kind: "integration_sync",
      toolId: "webmaster_links",
      dependsOn: [],
      build(input) {
        return zero("integration_sync", {
          target: "webmaster_links",
          projectId: input.projectId,
        });
      },
    },
    {
      stepId: "aggregate",
      order: 50,
      kind: "monitoring_aggregate",
      toolId: "monitoring_aggregate",
      dependsOn: ["traffic", "positions", "index", "filters", "links"],
      build(input) {
        return zero("monitoring_aggregate", {
          projectId: input.projectId,
          periodDays: input.periodDays,
        });
      },
    },
    {
      stepId: "report",
      order: 90,
      kind: "report_render",
      toolId: "report_render",
      dependsOn: ["aggregate"],
      build(input) {
        return {
          kind: "report_render",
          payload: { reportKind: "monitoring", projectId: input.projectId },
          laneContext: {},
          costEstimate: 0,
        };
      },
    },
  ],
});

const neuroMonitoring = definePipeline({
  id: "neuro_monitoring",
  specId: "F-T2-19",
  titleRu: "Нейро-мониторинг",
  descriptionRu:
    "Отслеживание видимости сайта/бренда в ответах нейросетей: проверки по набору промптов на выбранных движках, накопление базы и сводка с метриками (упоминания, цитирования, GEO Rank).",
  tier: "T2",
  schema: neuroMonitoringInputSchema,
  stepTitlesRu: {
    checks: "Нейро-проверки",
    bot_access: "Доступность AI-ботов и llms.txt",
    aggregate: "Сборка агрегата",
    report: "Сборка отчёта",
  },
  steps: [
    {
      stepId: "checks",
      order: 10,
      kind: "neuro_check",
      toolId: "neuro_spot_check",
      dependsOn: [],
      build(input) {
        return {
          kind: "neuro_check",
          payload: {
            projectId: input.projectId,
            promptSetId: input.promptSetId,
            engines: input.engines,
            region: input.region,
            repeats: input.repeats,
            promptOffset: 0,
            promptLimit: input.promptCount,
          },
          laneContext: {},
          costEstimate: creditsFor(
            "neuro.check",
            input.engines.length * input.promptCount * input.repeats,
          ),
        };
      },
    },
    {
      stepId: "bot_access",
      order: 20,
      kind: "tool_run",
      toolId: "ai_bot_access",
      dependsOn: ["checks"],
      build(input) {
        return zero("tool_run", {
          toolId: "ai_bot_access",
          projectId: input.projectId,
          checkLlmsTxt: true,
          fetchWithBotUa: false,
        });
      },
    },
    {
      stepId: "aggregate",
      order: 30,
      kind: "neuro_aggregate",
      toolId: "neuro_aggregate",
      dependsOn: ["checks", "bot_access"],
      build(input) {
        return zero("neuro_aggregate", {
          projectId: input.projectId,
          promptSetId: input.promptSetId,
          engines: input.engines,
        });
      },
    },
    {
      stepId: "report",
      order: 40,
      kind: "report_render",
      toolId: "report_render",
      dependsOn: ["aggregate"],
      build(input) {
        return {
          kind: "report_render",
          payload: { reportKind: "neuro_monitoring", projectId: input.projectId },
          laneContext: {},
          costEstimate: 0,
        };
      },
    },
  ],
});

const digestWeekly = definePipeline({
  id: "digest_weekly",
  specId: "F-T1-24",
  titleRu: "Еженедельный дайджест",
  descriptionRu:
    "DOCX-дайджест дельт за 7 дней: diff аудита, movers позиций, нейро-метрики, приоритеты TO DO. Уведомление «Дайджест готов» инициатору. Идемпотентно по ISO-неделе.",
  tier: "T1",
  schema: digestWeeklyInputSchema,
  stepTitlesRu: {
    report: "Сборка дайджеста",
  },
  steps: [
    {
      stepId: "report",
      order: 10,
      kind: "report_render",
      toolId: "report_render",
      dependsOn: [],
      build(input) {
        return {
          kind: "report_render",
          payload: { reportKind: "weekly_digest", projectId: input.projectId },
          laneContext: {},
          costEstimate: 0,
        };
      },
    },
  ],
});

const competitors = definePipeline({
  id: "competitors",
  specId: "F-T2-04",
  titleRu: "Конкуренты",
  descriptionRu:
    "Поиск конкурентов по поисковой выдаче на фразах из семантики: близость, доля видимости (SoV), кандидаты на подтверждение. Результат сохраняется в карточке запуска. Нужен набор фраз в семантике проекта.",
  tier: "T2",
  schema: competitorsInputSchema,
  stepTitlesRu: {
    discovery: "Поиск конкурентов по SERP",
  },
  steps: [
    {
      stepId: "discovery",
      order: 10,
      kind: "competitor_discovery",
      toolId: "competitors_discovery",
      dependsOn: [],
      build(input, ctx) {
        return {
          kind: "competitor_discovery",
          payload: {
            projectId: input.projectId,
            keywordSetId: input.keywordSetId ?? null,
            region: input.region,
            device: input.device,
            engine: input.engine,
            depth: input.depth,
            seedCrawl: input.seedCrawl,
            requestedMethod: input.method,
          },
          laneContext: serpLane(input.method, ctx),
          costEstimate: serpCost(input.keywordCount, input.depth),
        };
      },
    },
  ],
});

const semantics = definePipeline({
  id: "semantics",
  specId: "F-T1-05",
  titleRu: "Семантика",
  descriptionRu:
    "Сбор семантического ядра: подсказки поисковых систем, частотность Wordstat, лемматизация и группировка фраз. Результат сохраняется в семантике проекта и карточке запуска. Требует рабочие источники подсказок и Wordstat.",
  tier: "T1",
  schema: semanticsInputSchema,
  stepTitlesRu: {
    suggest: "Сбор подсказок",
    wordstat: "Сбор частот Wordstat",
    lemma: "Лемматизация и группировка",
    cluster: "Кластеризация по ТОП",
  },
  steps: [
    {
      stepId: "suggest",
      order: 10,
      kind: "suggest_collect",
      toolId: "suggest_collect",
      dependsOn: [],
      build(input, ctx) {
        return {
          kind: "suggest_collect",
          payload: {
            projectId: input.projectId ?? ctx.projectId,
            phrases: input.phrases,
            sources: "both",
            region: input.region,
            depth: 1,
            expand: true,
          },
          laneContext: {},
          costEstimate: creditsFor("suggest.request", input.phrases.length),
        };
      },
    },
    {
      stepId: "wordstat",
      order: 20,
      kind: "wordstat_collect",
      toolId: "wordstat_collect",
      dependsOn: [],
      build(input, ctx) {
        return {
          kind: "wordstat_collect",
          payload: {
            projectId: input.projectId ?? ctx.projectId,
            phrases: input.phrases,
            region: input.region,
            freqType: "base",
          },
          laneContext: {},
          costEstimate: creditsFor("wordstat.phrase", input.phrases.length),
        };
      },
    },
    {
      stepId: "lemma",
      order: 30,
      kind: "lemma",
      toolId: "lemma_group",
      dependsOn: ["suggest", "wordstat"],
      build(input, ctx) {
        return zero("lemma", {
          projectId: input.projectId ?? ctx.projectId,
          phrases: input.phrases,
          method: "lemma",
          saveAsSet: true,
        });
      },
    },
    {
      stepId: "cluster",
      order: 40,
      kind: "cluster_by_top",
      toolId: "cluster_by_top",
      dependsOn: ["lemma"],
      enabled: (input) => input.includeSerpTop,
      build(input, ctx) {
        const projectId = input.projectId ?? ctx.projectId;
        if (!projectId) {
          throw new Error("semantics: projectId обязателен для кластеризации по ТОП");
        }
        return {
          kind: "cluster_by_top",
          payload: {
            projectId,
            keywordSetId: null,
            keywordSetIdRef: "lemmaGroup.save.setId",
            region: input.region,
            device: ctx.device ?? "desktop",
            engine: "yandex",
            method: input.clustersMethod,
            threshold: 3,
            depth: 10,
          },
          laneContext: serpLane(undefined, ctx),
          costEstimate: serpCost(input.phrases.length, 10),
        };
      },
    },
  ],
});

const seoTagsByQuery = definePipeline({
  id: "seo_tags_by_query",
  specId: "F-T2-21",
  titleRu: "SEO-теги по запросу",
  descriptionRu:
    "По запросу собирает ТОП выдачи, проверяет Title/Description/H1 у полученных URL и находит проблемы (дубли, длины, отсутствие тегов). На выходе — таблица тегов и отчёт. Полезно для сравнения со страницами конкурентов.",
  tier: "T2",
  schema: seoTagsByQueryInputSchema,
  stepTitlesRu: {
    serp: "Сбор выдачи (SERP)",
    tags: "Проверка SEO-тегов",
    report: "Сборка отчёта",
  },
  steps: [
    {
      stepId: "serp",
      order: 10,
      kind: "serp_collect",
      toolId: "serp_top",
      dependsOn: [],
      build(input, ctx) {
        return {
          kind: "serp_collect",
          payload: {
            mode: "seo_tags",
            projectId: input.projectId,
            queries: input.queries,
            region: input.region,
            device: input.device,
            engine: input.engine,
            depth: input.depth,
            requestedMethod: input.method,
            /** F-T2-21: недоступный SERP — деградация; пустая выдача не выдаётся за результат. */
            partialOk: true,
          },
          laneContext: serpLane(input.method, ctx),
          costEstimate: serpCost(input.queries.length, input.depth),
        };
      },
    },
    {
      stepId: "tags",
      order: 20,
      kind: "tool_run",
      toolId: "seo_tags",
      dependsOn: ["serp"],
      build(input) {
        return {
          kind: "tool_run",
          payload: {
            toolId: "seo_tags",
            projectId: input.projectId,
            urlsFromStep: "serp",
            ...(input.ownUrls ? { ownUrls: input.ownUrls } : {}),
            generate: false,
            costBasis: "runtime",
          },
          laneContext: {},
          costEstimate: 0,
        };
      },
    },
    {
      stepId: "report",
      order: 30,
      kind: "report_render",
      toolId: "report_render",
      dependsOn: ["tags"],
      build(input) {
        return {
          kind: "report_render",
          payload: { reportKind: "seo_tags", projectId: input.projectId },
          laneContext: {},
          costEstimate: 0,
        };
      },
    },
  ],
});

function contentProduceLane(input: { engine: string; method: string }, ctx: ToolBuildContext): LaneContextInput {
  const method = input.method === "auto" ? ctx.method : input.method;
  if (input.engine !== "yandex" || method === "browser") {
    throw new PipelineInputError(
      "content_produce",
      ["Для SERP-бриффа сейчас доступен Yandex в service-lane; browser/Google не подменяются облачным fallback"],
    );
  }
  return method === "cloud" ? { method } : {};
}

const contentProduce = definePipeline({
  id: "content_produce",
  specId: "F-CONTENT-01",
  titleRu: "Производство статьи",
  descriptionRu:
    "Проверка конфликтов, SERP-бриф, генерация, редактура, проверка фактов по источникам и quality gates. Завершается ручным утверждением точной версии; публикация выполняется отдельным сценарием.",
  tier: "T2",
  schema: contentProduceInputSchema,
  stepTitlesRu: {
    plan: "План и preflight",
    copywriting: "SERP-бриф",
    brief: "Неизменяемый бриф",
    draft: "Черновик",
    edit: "Редактура",
    fact_check: "Проверка источников",
    gate: "Контроль качества",
  },
  steps: [
    {
      stepId: "plan",
      order: 10,
      kind: "content_plan",
      toolId: "content_plan",
      dependsOn: [],
      build(input) {
        return zero("content_plan", { ...input });
      },
    },
    {
      stepId: "copywriting",
      order: 20,
      kind: "tz_copywriting",
      toolId: "copywriting_brief",
      dependsOn: ["plan"],
      build(input, ctx) {
        return {
          kind: "tz_copywriting",
          payload: {
            projectId: input.projectId,
            queries: input.semanticCore.length > 0 ? input.semanticCore : [input.topic],
            region: input.region,
            device: input.device,
            engine: input.engine,
            method: input.method,
            topDepth: 10,
            ourUrl: input.primaryUrl,
          },
          laneContext: contentProduceLane(input, ctx),
          costEstimate: creditsFor("serp.query", input.semanticCore.length || 1) + creditsFor("crawl.page", 100),
        };
      },
    },
    {
      stepId: "brief",
      order: 30,
      kind: "content_brief",
      toolId: "content_produce",
      dependsOn: ["plan", "copywriting"],
      build(input) {
        return zero("content_brief", { ...input });
      },
    },
    {
      stepId: "draft",
      order: 40,
      kind: "content_draft",
      toolId: "content_produce",
      dependsOn: ["brief"],
      build(input) {
        return {
          kind: "content_draft",
          payload: { ...input },
          laneContext: {},
          costEstimate: creditsFor("llm.call", 1),
        };
      },
    },
    {
      stepId: "edit",
      order: 50,
      kind: "content_edit",
      toolId: "content_produce",
      dependsOn: ["draft"],
      build(input) {
        return {
          kind: "content_edit",
          payload: { ...input },
          laneContext: {},
          costEstimate: creditsFor("llm.call", 1),
        };
      },
    },
    {
      stepId: "fact_check",
      order: 60,
      kind: "content_fact_check",
      toolId: "content_produce",
      dependsOn: ["edit"],
      build(input) {
        return {
          kind: "content_fact_check",
          payload: { ...input },
          laneContext: {},
          costEstimate: creditsFor("crawl.page", input.sources.length),
        };
      },
    },
    {
      stepId: "gate",
      order: 70,
      kind: "content_gate",
      toolId: "content_produce",
      dependsOn: ["fact_check"],
      build(input) {
        return zero("content_gate", { ...input });
      },
    },
  ],
});

const contentRelease = definePipeline({
  id: "content_release",
  specId: "F-CONTENT-02",
  titleRu: "Публикация и откат статьи",
  descriptionRu:
    "Создаёт отдельную GitHub-ветку и PR, затем проверяет живую страницу до перевода в published. Откат также создаёт новый PR с предыдущей версией и никогда не пушит прямо в основную ветку.",
  tier: "T2",
  schema: contentReleaseInputSchema,
  stepTitlesRu: { release: "PR, публикация и проверка" },
  steps: [
    {
      stepId: "release",
      order: 10,
      kind: (input) => input.operation === "rollback" ? "content_rollback" : "content_publish",
      toolId: "content_release",
      dependsOn: [],
      build(input) {
        return {
          kind: input.operation === "rollback" ? "content_rollback" : "content_publish",
          payload: { ...input },
          laneContext: {},
          costEstimate: 0,
        };
      },
    },
  ],
});

export const PIPELINES: readonly PipelineDescriptor[] = [
  quickAudit,
  fullDiagnostics,
  monitoring,
  neuroMonitoring,
  competitors,
  semantics,
  seoTagsByQuery,
  contentProduce,
  contentRelease,
  digestWeekly,
];

const PIPELINES_BY_ID = new Map(PIPELINES.map((pipeline) => [pipeline.id, pipeline]));

export function getPipeline(templateId: string): PipelineDescriptor {
  const pipeline = PIPELINES_BY_ID.get(templateId as PipelineId);
  if (!pipeline) throw new PipelineNotFoundError(templateId);
  return pipeline;
}

// ---------------------------------------------------------------------------
// План запуска: шаги → unit-спеки с индексами depends_on
// ---------------------------------------------------------------------------

export interface PipelinePlanStep {
  stepId: string;
  order: number;
  kind: JobKind;
  toolId: string;
  dependsOn: string[];
  unitIndex: number;
}

export type PipelinePlan = FrozenPipelinePlan;

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

export function buildPipelinePlan(
  templateId: string,
  rawInput: unknown,
  ctx: ToolBuildContext,
): PipelinePlan {
  const pipeline = getPipeline(templateId);
  const parsed = pipeline.schema.safeParse(rawInput);
  if (!parsed.success) {
    throw new PipelineInputError(
      pipeline.id,
      parsed.error.issues.map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`),
    );
  }

  const built = pipeline.buildSteps(parsed.data, ctx);
  if (built.length === 0) {
    throw new Error(`Pipeline ${pipeline.id} produced no steps`);
  }

  const known = new Set(built.map((step) => step.stepId));
  if (known.size !== built.length) {
    throw new Error(`Pipeline ${pipeline.id} has duplicate step ids`);
  }
  const declared = new Set(pipeline.stepIds);

  const units: UnitSpecInput[] = [];
  const steps: PipelinePlanStep[] = [];
  const indicesByStep = new Map<string, number[]>();

  for (const step of built) {
    const activeDependencies: string[] = [];
    for (const dependency of step.dependsOn) {
      if (!declared.has(dependency)) {
        throw new Error(`Pipeline ${pipeline.id}: step ${step.stepId} depends on unknown step ${dependency}`);
      }
      // Шаг выключен входом сценария — зависимость просто не создаётся.
      if (!known.has(dependency)) continue;
      if (!indicesByStep.has(dependency)) {
        throw new Error(
          `Pipeline ${pipeline.id}: step ${step.stepId} depends on ${dependency}, which must come earlier`,
        );
      }
      activeDependencies.push(dependency);
    }

    const dependsOn = activeDependencies.flatMap((dependency) => indicesByStep.get(dependency) ?? []);
    const unitIndex = units.length;

    const validated = unitSpecSchema.safeParse({
      ...step.unit,
      unitIndex,
      dependsOn: dependsOn.length > 0 ? dependsOn : undefined,
    });
    if (!validated.success) {
      throw new Error(
        `Pipeline ${pipeline.id}: invalid unit for step ${step.stepId}: ` +
          validated.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; "),
      );
    }

    units.push(validated.data);
    indicesByStep.set(step.stepId, [unitIndex]);
    steps.push({
      stepId: step.stepId,
      order: step.order,
      kind: step.kind,
      toolId: step.toolId,
      dependsOn: activeDependencies,
      unitIndex,
    });
  }

  const creditsTotal = round4(units.reduce((sum, unit) => sum + unit.costEstimate, 0));
  const costUsdTotal = round8(units.reduce((sum, unit) => sum + unit.costUsdEstimate, 0));

  const candidate = {
    templateId: pipeline.id,
    specId: pipeline.specId,
    titleRu: pipeline.titleRu,
    input: parsed.data,
    context: { ...ctx },
    steps,
    units,
    creditsTotal,
    costUsdTotal,
  };
  return deepFreeze(frozenPipelinePlanSchema.parse(candidate));
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

function round8(value: number): number {
  return Math.round(value * 100_000_000) / 100_000_000;
}
