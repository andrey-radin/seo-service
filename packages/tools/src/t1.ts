import { z } from "zod";
import { creditsFor, uuidSchema } from "@seo/shared";
import { buildPipelinePlan, quickAuditInputSchema } from "./pipelines";
import { defineTool, type ToolUnitDraft } from "./types";
import {
  depthSchema,
  deviceSchema,
  importFileRefSchema,
  limitSchema,
  mappingSchema,
  minusWordsSchema,
  phrasesSchema,
  regionSchema,
  serpEngineSchema,
  urlsSchema,
} from "./schemas";

/** T1 — базовые инструменты без массовой выдачи (§15). */

const crawl = (pages: number, renderJs = false): ToolUnitDraft => ({
  kind: "crawl",
  payload: { limit: pages, renderJs },
  laneContext: { renderJs },
  costEstimate: creditsFor("crawl.page", pages),
});

export const topvisorImport = defineTool({
  id: "topvisor_import",
  specId: "F-T1-01",
  tier: "T1",
  titleRu: "Импорт TopVisor",
  descriptionRu: "Загрузка ядра с позициями (частоты, конкуренты, ТОП) как основного источника позиций.",
  schema: z.object({
    projectId: uuidSchema,
    files: z.array(importFileRefSchema).min(1).max(10),
    mapping: mappingSchema.default({ columns: {}, duplicateMode: "skip" }),
    defaults: z
      .object({
        date: z.iso.date().optional(),
        engine: serpEngineSchema.optional(),
        region: regionSchema.optional(),
        device: deviceSchema.optional(),
      })
      .default({}),
    dryRun: z.boolean().default(false),
  }),
  buildUnits(input) {
    return [
      {
        kind: "topvisor_import",
        payload: {
          projectId: input.projectId,
          files: input.files,
          mapping: input.mapping,
          defaults: input.defaults,
          dryRun: input.dryRun,
        },
        laneContext: {},
        costEstimate: 0,
      },
    ];
  },
});

export const listImport = defineTool({
  id: "list_import",
  specId: "F-T1-02",
  tier: "T1",
  titleRu: "Универсальный импорт списков",
  descriptionRu: "Импорт набора ключевых фраз, списка URL или произвольного списка.",
  schema: z.object({
    projectId: uuidSchema,
    kind: z.enum(["keywords", "urls", "generic"]),
    files: z.array(importFileRefSchema).min(1).max(10),
    mapping: mappingSchema.default({ columns: {}, duplicateMode: "skip" }),
    keywordSetName: z.string().min(1).max(200).optional(),
    minusWords: minusWordsSchema,
  }),
  buildUnits(input) {
    return [
      {
        kind: "generic_import",
        payload: {
          projectId: input.projectId,
          kind: input.kind,
          files: input.files,
          mapping: input.mapping,
          keywordSetName: input.keywordSetName ?? null,
          minusWords: input.minusWords,
        },
        laneContext: {},
        costEstimate: 0,
      },
    ];
  },
});

export const listOps = defineTool({
  id: "list_ops",
  specId: "F-T1-03",
  tier: "T1",
  titleRu: "Работа со списками",
  descriptionRu: "Дедуп, пересечение, разность и сравнение списков фраз/URL/строк.",
  schema: z.object({
    operation: z.enum(["dedupe", "intersect", "difference", "compare", "normalize"]),
    left: z.array(z.string().max(2048)).min(1).max(100_000),
    right: z.array(z.string().max(2048)).max(100_000).optional(),
    lemmatize: z.boolean().default(false),
    caseSensitive: z.boolean().default(false),
    psl: z.boolean().default(false),
    trim: z.boolean().default(true),
  }),
  buildUnits(input) {
    return [
      {
        kind: "list_ops",
        payload: input,
        laneContext: {},
        costEstimate: 0,
      },
    ];
  },
});

export const wordstatCollect = defineTool({
  id: "wordstat_collect",
  specId: "F-T1-04",
  tier: "T1",
  titleRu: "Wordstat: частоты",
  descriptionRu: "Массовая частотность по региону с явным типом частотности.",
  schema: z.object({
    projectId: uuidSchema.optional(),
    phrases: phrasesSchema(1000),
    region: regionSchema,
    freqType: z.enum(["base", "phrase", "exact"]).default("base"),
    provider: z.enum(["auto", "cloud", "agent"]).default("auto"),
    /** Итоговый источник фиксируется в кэше; auto резолвится при постановке. */
    source: z.enum(["cloud", "agent"]).optional(),
  }),
  buildUnits(input, ctx) {
    const source = input.source ?? (input.provider === "cloud" ? "cloud" : input.provider === "agent" ? "agent" : undefined);
    return [
      {
        kind: "wordstat_collect",
        payload: {
          projectId: input.projectId ?? ctx.projectId,
          phrases: input.phrases,
          region: input.region,
          freqType: input.freqType,
          source: source ?? null,
        },
        laneContext: source ? { wordstatSource: source } : {},
        costEstimate: creditsFor("wordstat.phrase", input.phrases.length),
      },
    ];
  },
});

export const suggestCollect = defineTool({
  id: "suggest_collect",
  specId: "F-T1-05",
  tier: "T1",
  titleRu: "Подсказки поисковых систем",
  descriptionRu: "Сбор поисковых подсказок с рекурсивным расширением ядра.",
  schema: z.object({
    projectId: uuidSchema.optional(),
    phrases: phrasesSchema(1000),
    sources: z.enum(["yandex", "google", "both"]).default("both"),
    region: regionSchema,
    depth: depthSchema(1, 3).default(1),
    minusWords: minusWordsSchema,
    expand: z.boolean().default(true),
  }),
  buildUnits(input, ctx) {
    return [
      {
        kind: "suggest_collect",
        payload: {
          projectId: input.projectId ?? ctx.projectId,
          phrases: input.phrases,
          sources: input.sources,
          region: input.region,
          depth: input.depth,
          minusWords: input.minusWords,
          expand: input.expand,
        },
        laneContext: {},
        costEstimate: creditsFor("suggest.request", input.phrases.length),
      },
    ];
  },
});

export const lemmaGroup = defineTool({
  id: "lemma_group",
  specId: "F-T1-06",
  tier: "T1",
  titleRu: "Лемматизация и группировка без SERP",
  descriptionRu: "Нормализация, дедуп и кластеризация фраз по леммам/маскам.",
  schema: z.object({
    projectId: uuidSchema.optional(),
    phrases: phrasesSchema(50_000),
    method: z.enum(["lemma", "mask"]).default("lemma"),
    threshold: z.number().min(0).max(1).default(0.6),
    minusWords: minusWordsSchema,
    saveAsSet: z.boolean().default(true),
  }),
  buildUnits(input, ctx) {
    return [
      {
        kind: "lemma",
        payload: { ...input, projectId: input.projectId ?? ctx.projectId },
        laneContext: {},
        costEstimate: 0,
      },
    ];
  },
});

export const webmasterQueries = defineTool({
  id: "webmaster_queries",
  specId: "F-T1-07",
  tier: "T1",
  titleRu: "Запросы Вебмастер/GSC",
  descriptionRu: "Реальные запросы сайта: показы, клики, CTR, позиция.",
  schema: z.object({
    projectId: uuidSchema,
    source: z.enum(["webmaster", "gsc", "both"]).default("both"),
    periodDays: limitSchema(1, 180).default(28),
    limit: limitSchema(1, 10_000).default(1000),
    sortBy: z.enum(["impressions", "clicks", "ctr", "position"]).default("impressions"),
  }),
  buildUnits(input) {
    return [
      {
        kind: "integration_sync",
        payload: { target: "queries", ...input, projectId: input.projectId },
        laneContext: {},
        costEstimate: 0,
      },
    ];
  },
});

export const textAnalyzer = defineTool({
  id: "text_analyzer",
  specId: "F-T1-08",
  tier: "T1",
  titleRu: "Текстовые анализаторы",
  descriptionRu: "Тошнота, водность, частотность лемм, объём, облако, внутренняя уникальность.",
  schema: z
    .object({
      projectId: uuidSchema.optional(),
      url: z.url().max(2048).optional(),
      text: z.string().min(1).max(20 * 1024 * 1024).optional(),
      shingleSize: z.int().min(3).max(5).default(3),
      compareWithCrawl: z.boolean().default(false),
      dropStopwords: z.boolean().default(false),
      renderJs: z.boolean().default(false),
    })
    .refine((value) => Boolean(value.url) !== Boolean(value.text), {
      message: "exactly one of url|text is required",
    }),
  buildUnits(input, ctx) {
    const usesUrl = Boolean(input.url);
    return [
      {
        kind: "text_analysis",
        payload: { ...input, projectId: input.projectId ?? ctx.projectId },
        laneContext: { renderJs: input.renderJs },
        costEstimate: usesUrl ? creditsFor("tech.url", 1) : 0,
      },
    ];
  },
});

export const zoneRelevance = defineTool({
  id: "zone_relevance",
  specId: "F-T1-09",
  tier: "T1",
  titleRu: "Релевантность зон и переоптимизация",
  descriptionRu: "Распределение запроса по зонам документа, признаки переоптимизации.",
  schema: z.object({
    projectId: uuidSchema.optional(),
    url: z.url().max(2048),
    queries: phrasesSchema(50),
    useSerpMedian: z.boolean().default(false),
    renderJs: z.boolean().default(false),
  }),
  buildUnits(input, ctx) {
    return [
      {
        kind: "text_analysis",
        payload: { mode: "zone_relevance", ...input, projectId: input.projectId ?? ctx.projectId },
        laneContext: { renderJs: input.renderJs },
        costEstimate: creditsFor("tech.url", 1),
      },
    ];
  },
});

export const seoTags = defineTool({
  id: "seo_tags",
  specId: "F-T1-10",
  tier: "T1",
  titleRu: "SEO-теги списка URL",
  descriptionRu: "Title/Description/H1 по списку URL, проверки дублей и длин, генератор TDH.",
  schema: z.object({
    projectId: uuidSchema.optional(),
    urls: urlsSchema(1000),
    template: z.string().max(2000).optional(),
    generate: z.boolean().default(false),
    renderJs: z.boolean().default(false),
  }),
  buildUnits(input, ctx) {
    const renderJs = input.renderJs;
    return [
      {
        kind: "tool_run",
        payload: {
          toolId: "seo_tags",
          projectId: input.projectId ?? ctx.projectId,
          urls: input.urls,
          template: input.template ?? null,
          generate: input.generate,
          renderJs,
        },
        laneContext: { renderJs },
        costEstimate: creditsFor("tech.url", input.urls.length),
      },
    ];
  },
});

export const siteStructure = defineTool({
  id: "site_structure",
  specId: "F-T1-11",
  tier: "T1",
  titleRu: "Структура сайта",
  descriptionRu: "Древо сайта, список страниц, папки и глубины.",
  schema: z.object({
    projectId: uuidSchema.optional(),
    url: z.url().max(2048),
    scope: z.enum(["domain", "subdomain", "folder", "url_list"]).default("domain"),
    includeSubdomains: z.boolean().default(false),
    folderPath: z.string().max(1024).optional(),
    limit: limitSchema(1, 100_000).default(5000),
    renderJs: z.boolean().default(false),
  }),
  buildUnits(input, ctx) {
    return [
      {
        kind: "crawl",
        payload: { mode: "site_structure", ...input, projectId: input.projectId ?? ctx.projectId },
        laneContext: { renderJs: input.renderJs },
        costEstimate: creditsFor("crawl.page", input.limit),
      },
    ];
  },
});

export const techChecks = defineTool({
  id: "tech_checks",
  specId: "F-T1-12",
  tier: "T1",
  titleRu: "Технические проверки URL",
  descriptionRu: "Код ответа, TTFB, SSL, security-заголовки, redirect-цепочки.",
  schema: z.object({
    projectId: uuidSchema.optional(),
    urls: urlsSchema(1000),
    followRedirects: z.boolean().default(true),
    checkSsl: z.boolean().default(true),
    checkHeaders: z.boolean().default(true),
    renderJs: z.boolean().default(false),
  }),
  buildUnits(input, ctx) {
    return [
      {
        kind: "checks",
        payload: { ...input, projectId: input.projectId ?? ctx.projectId },
        laneContext: { renderJs: input.renderJs },
        costEstimate: creditsFor("tech.url", input.urls.length),
      },
    ];
  },
});

export const sitemapAudit = defineTool({
  id: "sitemap_audit",
  specId: "F-T1-13",
  tier: "T1",
  titleRu: "Анализ XML-sitemap",
  descriptionRu: "Валидность sitemap, битые и неиндексируемые URL, вложенные индексы.",
  schema: z.object({
    projectId: uuidSchema.optional(),
    sitemapUrl: z.url().max(2048).optional(),
    discover: z.boolean().default(true),
    compareWithCrawl: z.boolean().default(false),
  }),
  buildUnits(input, ctx) {
    return [
      {
        kind: "tool_run",
        payload: { toolId: "sitemap_audit", ...input, projectId: input.projectId ?? ctx.projectId },
        laneContext: {},
        costEstimate: creditsFor("sitemap.url", 1),
      },
    ];
  },
});

export const quickAudit = defineTool({
  id: "quick_audit",
  specId: "F-T1-14",
  tier: "T1",
  titleRu: "Быстрый аудит",
  descriptionRu: "Lite-аудит 100–500 страниц с базовыми правилами, скором и отчётом.",
  schema: quickAuditInputSchema,
  buildUnits(input, ctx) {
    const plan = buildPipelinePlan("quick_audit", input, ctx);
    return [
      {
        kind: "pipeline_orchestrator",
        payload: { templateId: plan.templateId, input: plan.input, plan },
        laneContext: {},
        costEstimate: plan.creditsTotal,
        costUsdEstimate: plan.costUsdTotal,
      },
    ];
  },
});

export const generators = defineTool({
  id: "generators",
  specId: "F-T1-15",
  tier: "T1",
  titleRu: "Генераторы",
  descriptionRu: "robots.txt, sitemap.xml, JSON-LD, UTM, превью сниппета и хлебных крошек.",
  schema: z.object({
    kind: z.enum(["robots", "sitemap", "jsonld", "utm", "snippet_preview"]),
    domain: z.string().min(1).max(255),
    params: z.record(z.string(), z.unknown()).default({}),
  }),
  buildUnits(input) {
    return [
      {
        kind: "tool_run",
        payload: { toolId: "generators", ...input },
        laneContext: {},
        costEstimate: 0,
      },
    ];
  },
});

export const aiBotAccess = defineTool({
  id: "ai_bot_access",
  specId: "F-T1-16",
  tier: "T1",
  titleRu: "Доступность для нейроботов",
  descriptionRu: "robots-политика для AI-ботов и валидность llms.txt.",
  schema: z.object({
    projectId: uuidSchema.optional(),
    url: z.url().max(2048),
    checkLlmsTxt: z.boolean().default(true),
    fetchWithBotUa: z.boolean().default(false),
  }),
  buildUnits(input, ctx) {
    return [
      {
        kind: "tool_run",
        payload: { toolId: "ai_bot_access", ...input, projectId: input.projectId ?? ctx.projectId },
        laneContext: {},
        costEstimate: creditsFor("tech.url", 1),
      },
    ];
  },
});

export const regionBinding = defineTool({
  id: "region_binding",
  specId: "F-T1-17",
  tier: "T1",
  titleRu: "Региональная привязка сайта",
  descriptionRu: "Регион сайта в Яндекс Вебмастере.",
  schema: z.object({ projectId: uuidSchema }),
  buildUnits(input) {
    return [
      {
        kind: "integration_sync",
        payload: { projectId: input.projectId, target: "webmaster_region" },
        laneContext: {},
        costEstimate: 0,
      },
    ];
  },
});

export const trafficSync = defineTool({
  id: "traffic_sync",
  specId: "F-T1-18",
  tier: "T1",
  titleRu: "Трафик и цели",
  descriptionRu: "Посещаемость, каналы и цели из Метрики/GSC для графиков и фильтров.",
  schema: z.object({
    projectId: uuidSchema,
    source: z.enum(["metrika", "gsc", "both"]).default("metrika"),
    periodDays: limitSchema(1, 365).default(28),
    /** id целей Метрики; без списка возвращаются все цели счётчика. */
    goalIds: z.array(z.string().min(1)).max(50).optional(),
  }),
  buildUnits(input) {
    return [
      {
        kind: "integration_sync",
        payload: { target: "traffic", ...input, projectId: input.projectId },
        laneContext: {},
        costEstimate: 0,
      },
    ];
  },
});

export const kpiCalculator = defineTool({
  id: "kpi_calculator",
  specId: "F-T1-19",
  tier: "T1",
  titleRu: "KPI-калькулятор",
  descriptionRu: "13 бизнес-KPI: ROI, LTV, CAC, CPA, CR, CTR, CPC и другие.",
  schema: z.object({
    metrics: z.record(z.string(), z.number().finite()),
  }),
  buildUnits(input) {
    return [
      {
        kind: "tool_run",
        payload: { toolId: "kpi_calculator", metrics: input.metrics },
        laneContext: {},
        costEstimate: 0,
      },
    ];
  },
});

export const projectExport = defineTool({
  id: "project_export",
  specId: "F-T1-20",
  tier: "T1",
  titleRu: "Экспорт проекта",
  descriptionRu: "Выгрузка данных проекта в zip.",
  schema: z.object({ projectId: uuidSchema, includeEvidence: z.boolean().default(false) }),
  buildUnits(input) {
    return [{ kind: "project_export", payload: input, laneContext: {}, costEstimate: 0 }];
  },
});

export const projectDelete = defineTool({
  id: "project_delete",
  specId: "F-T1-20",
  tier: "T1",
  titleRu: "Удаление проекта",
  descriptionRu: "Каскадное удаление данных проекта с dry-run и подтверждением.",
  schema: z.object({
    projectId: uuidSchema,
    confirmDomain: z.string().min(1).max(255),
    fullClientDataPurge: z.boolean().default(false),
  }),
  buildUnits(input) {
    return [{ kind: "project_delete", payload: input, laneContext: {}, costEstimate: 0 }];
  },
});

export const urlGroups = defineTool({
  id: "url_groups",
  specId: "F-T1-21",
  tier: "T1",
  titleRu: "Группы URL",
  descriptionRu: "Создание, наполнение и привязка групп продвигаемых URL.",
  schema: z.object({
    projectId: uuidSchema,
    name: z.string().min(1).max(200),
    urls: urlsSchema(5000),
    keywordIds: z.array(uuidSchema).max(50_000).default([]),
  }),
  buildUnits(input) {
    return [{ kind: "tool_run", payload: { toolId: "url_groups", ...input }, laneContext: {}, costEstimate: 0 }];
  },
});

export const projectEvents = defineTool({
  id: "project_events",
  specId: "F-T1-22",
  tier: "T1",
  titleRu: "События проекта",
  descriptionRu: "Аннотации правок, релизов и кампаний на таймлайне.",
  schema: z.object({
    projectId: uuidSchema,
    date: z.iso.date(),
    title: z.string().min(1).max(300),
    kind: z.enum(["edit", "release", "campaign", "external", "todo_done"]),
    description: z.string().max(4000).optional(),
    urlGroupId: uuidSchema.optional(),
  }),
  buildUnits(input) {
    return [{ kind: "tool_run", payload: { toolId: "project_events", ...input }, laneContext: {}, costEstimate: 0 }];
  },
});

export const projectReport = defineTool({
  id: "project_report",
  specId: "F-T1-23",
  tier: "T1",
  titleRu: "DOCX-отчёт проекта",
  descriptionRu:
    "Сводный .docx для пересылки: скоры, находки, нейро-видимость, источники цитирований, TO DO. 0 кредитов.",
  schema: z.object({ projectId: uuidSchema }),
  buildUnits(input) {
    return [
      {
        kind: "report_render" as const,
        payload: { reportKind: "project_summary", projectId: input.projectId },
        laneContext: {},
        costEstimate: 0,
      },
    ];
  },
});

export const weeklyDigest = defineTool({
  id: "weekly_digest",
  specId: "F-T1-24",
  tier: "T1",
  titleRu: "Еженедельный дайджест",
  descriptionRu:
    "DOCX-дайджест дельт за 7 дней: diff аудита, movers позиций, нейро-метрики, приоритеты TO DO + уведомление. 0 кредитов.",
  schema: z.object({ projectId: uuidSchema }),
  buildUnits(input) {
    return [
      {
        kind: "report_render" as const,
        payload: { reportKind: "weekly_digest", projectId: input.projectId },
        laneContext: {},
        costEstimate: 0,
      },
    ];
  },
});

export const pageDrift = defineTool({
  id: "page_drift",
  specId: "F-T1-25",
  tier: "T1",
  titleRu: "Дрифт-мониторинг страниц",
  descriptionRu:
    "Сверка живых опубликованных страниц с baseline-снимком (title, canonical, description, H1, объём, noindex). Отчёт в манифесте запуска. 0 кредитов.",
  schema: z.object({
    projectId: uuidSchema,
    limit: z.int().min(1).max(50).default(20),
  }),
  buildUnits(input) {
    return [
      {
        kind: "page_drift_check" as const,
        payload: { projectId: input.projectId, limit: input.limit },
        laneContext: {},
        costEstimate: 0,
      },
    ];
  },
});

export const aiReferralTraffic = defineTool({
  id: "ai_referral_traffic",
  specId: "F-T1-26",
  tier: "T1",
  titleRu: "Трафик из ИИ-ассистентов",
  descriptionRu:
    "Визиты и пользователи из ChatGPT, Perplexity, Алисы и других ИИ-ассистентов по referer-домену из Метрики, CSV-отчёт. 0 кредитов.",
  schema: z.object({
    projectId: uuidSchema,
    periodDays: limitSchema(1, 180).default(28),
  }).strict(),
  buildUnits(input) {
    return [
      {
        kind: "integration_sync",
        payload: { target: "ai_referrals", projectId: input.projectId, periodDays: input.periodDays },
        laneContext: {},
        costEstimate: 0,
      },
    ];
  },
});

export const backlinkProfile = defineTool({
  id: "backlink_profile",
  specId: "F-T1-27",
  tier: "T1",
  titleRu: "Ссылочный профиль (импорт Вебмастера)",
  descriptionRu:
    "Входящие внешние ссылки из Яндекс.Вебмастера: доноры, цели, новые за 30 дней, динамика по месяцам, CSV. 0 кредитов.",
  schema: z.object({
    projectId: uuidSchema,
    maxLinks: limitSchema(1, 1_000).default(500),
  }).strict(),
  buildUnits(input) {
    return [
      {
        kind: "integration_sync",
        payload: { target: "backlinks", projectId: input.projectId, maxLinks: input.maxLinks },
        laneContext: {},
        costEstimate: 0,
      },
    ];
  },
});

export const T1_TOOLS = [
  topvisorImport,
  listImport,
  listOps,
  wordstatCollect,
  suggestCollect,
  lemmaGroup,
  webmasterQueries,
  textAnalyzer,
  zoneRelevance,
  seoTags,
  siteStructure,
  techChecks,
  sitemapAudit,
  quickAudit,
  generators,
  aiBotAccess,
  regionBinding,
  trafficSync,
  kpiCalculator,
  projectExport,
  projectDelete,
  urlGroups,
  projectEvents,
  projectReport,
  weeklyDigest,
  pageDrift,
  aiReferralTraffic,
  backlinkProfile,
] as const;

export { crawl };
