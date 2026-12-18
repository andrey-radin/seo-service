import { z } from "zod";
import { creditsFor, uuidSchema, type JobKind } from "@seo/shared";
import {
  buildPipelinePlan,
  fullDiagnosticsInputSchema,
  monitoringInputSchema,
  neuroMonitoringInputSchema,
  seoTagsByQueryInputSchema,
} from "./pipelines";
import { defineTool, ToolInputError, type ToolUnitDraft } from "./types";
import {
  depthSchema,
  deviceSchema,
  limitSchema,
  methodSchema,
  minusWordsSchema,
  neuroEngineSchema,
  NEURO_ENGINE_LIMIT,
  phrasesSchema,
  regionDeviceSchema,
  regionSchema,
  serpEngineSchema,
  urlsSchema,
} from "./schemas";

/** T2 — инструменты с SERP/нейро/скорингом (§15). */

const serpUnits = (
  kind: Extract<JobKind, "serp_collect" | "serp_position_check">,
  queries: readonly string[],
  payload: Record<string, unknown>,
  pricePerQuery: number,
): ToolUnitDraft[] =>
  queries.map((query, index) => ({
    kind,
    payload: { ...payload, query },
    laneContext: {},
    costEstimate: creditsFor("serp.query", pricePerQuery),
    unitIndex: index,
  }));

export const serpPositionCheck = defineTool({
  id: "serp_position_check",
  specId: "F-T2-01",
  tier: "T2",
  titleRu: "Точечная проверка позиции",
  descriptionRu: "Ad-hoc позиция по запросу: organic position, наши URL, фичи выдачи.",
  schema: z.object({
    projectId: uuidSchema.optional(),
    queries: phrasesSchema(50),
    domain: z.string().min(1).max(255),
    ...regionDeviceSchema.shape,
    method: methodSchema.default("auto"),
    depth: depthSchema(10, 100).default(10),
  }),
  buildUnits(input, ctx) {
    return serpUnits(
      "serp_position_check",
      input.queries,
      {
        projectId: input.projectId ?? ctx.projectId,
        domain: input.domain,
        region: input.region,
        device: input.device,
        engine: input.engine,
        depth: input.depth,
        requestedMethod: input.method,
      },
      1,
    );
  },
});

export const serpTop = defineTool({
  id: "serp_top",
  specId: "F-T2-02",
  tier: "T2",
  titleRu: "ТОП-URL и сниппеты",
  descriptionRu: "Выгрузка TOP-N URL, сниппетов и подсветок.",
  schema: z.object({
    projectId: uuidSchema.optional(),
    queries: phrasesSchema(100),
    region: regionSchema,
    device: deviceSchema,
    engine: serpEngineSchema.default("yandex"),
    method: methodSchema.default("auto"),
    depth: depthSchema(10, 200).default(10),
  }),
  buildUnits(input, ctx) {
    return serpUnits(
      "serp_collect",
      input.queries,
      {
        projectId: input.projectId ?? ctx.projectId,
        region: input.region,
        device: input.device,
        engine: input.engine,
        depth: input.depth,
        requestedMethod: input.method,
      },
      Math.ceil(input.depth / 10),
    );
  },
});

export const serpMetrics = defineTool({
  id: "serp_metrics",
  specId: "F-T2-03",
  tier: "T2",
  titleRu: "Анализ ТОП-10 по показателям",
  descriptionRu: "Сравнение конкурентов из TOP-10 по запросу или группе.",
  schema: z.object({
    projectId: uuidSchema.optional(),
    queries: phrasesSchema(100),
    region: regionSchema,
    device: deviceSchema,
    engine: serpEngineSchema.default("yandex"),
    method: methodSchema.default("auto"),
    depth: z.literal(10).default(10),
  }),
  buildUnits(input, ctx) {
    return serpUnits(
      "serp_collect",
      input.queries,
      {
        mode: "serp_metrics",
        projectId: input.projectId ?? ctx.projectId,
        region: input.region,
        device: input.device,
        engine: input.engine,
        depth: 10,
        requestedMethod: input.method,
      },
      1,
    );
  },
});

export const competitorsDiscovery = defineTool({
  id: "competitors_discovery",
  specId: "F-T2-04",
  tier: "T2",
  titleRu: "Конкуренты: discovery и SoV",
  descriptionRu: "Поиск конкурентов по выдаче, близость, доля видимости, кандидаты на подтверждение.",
  schema: z.object({
    projectId: uuidSchema,
    queries: phrasesSchema(1000),
    region: regionSchema,
    device: deviceSchema,
    engine: serpEngineSchema.default("yandex"),
    method: methodSchema.default("auto"),
    depth: depthSchema(10, 50).default(10),
    seedCrawl: z.boolean().default(false),
  }),
  buildUnits(input, ctx) {
    // Одна unit-джоба на весь discovery: queries_seen/top-N/SoV/Jaccard считаются
    // по объединению фраз, и разбиение по фразам сделало бы агрегаты частичными.
    return [
      {
        kind: "competitor_discovery",
        payload: {
          projectId: input.projectId,
          queries: input.queries,
          region: input.region,
          device: input.device,
          engine: input.engine,
          depth: input.depth,
          seedCrawl: input.seedCrawl,
          requestedMethod: input.method,
          ownerProjectId: ctx.projectId,
        },
        laneContext: {},
        costEstimate: creditsFor("serp.query", input.queries.length),
        unitIndex: 0,
      },
    ];
  },
});

export const indexCheck = defineTool({
  id: "index_check",
  specId: "F-T2-05",
  tier: "T2",
  titleRu: "Проверка индексации",
  descriptionRu: "Индексация URL через GSC inspection, Вебмастер или SERP.",
  schema: z.object({
    projectId: uuidSchema,
    urls: urlsSchema(1000),
    source: z.enum(["gsc_inspection", "webmaster", "serp_site"]).default("webmaster"),
    method: methodSchema.default("auto"),
  }),
  buildUnits(input) {
    return [
      {
        kind: "index_check",
        payload: { projectId: input.projectId, urls: input.urls, source: input.source, requestedMethod: input.method },
        laneContext:
          input.source === "serp_site" && input.method !== "auto" ? { method: input.method } : {},
        costEstimate: creditsFor("index.api", input.urls.length),
      },
    ];
  },
});

export const indexSubmit = defineTool({
  id: "index_submit",
  specId: "F-T2-05",
  tier: "T2",
  titleRu: "Отправка на индексацию",
  descriptionRu: "IndexNow и API Вебмастера/GSC.",
  schema: z.object({
    projectId: uuidSchema,
    urls: urlsSchema(1000),
    channel: z.enum(["indexnow", "webmaster", "gsc"]).default("indexnow"),
  }),
  buildUnits(input) {
    return [
      {
        kind: "index_submit",
        payload: input,
        laneContext: {},
        costEstimate: creditsFor("index.api", input.urls.length),
      },
    ];
  },
});

export const bulkSiteAnalysis = defineTool({
  id: "bulk_site_analysis",
  specId: "F-T2-06",
  tier: "T2",
  titleRu: "Быстрый анализ списка сайтов",
  descriptionRu: "Пакетная проверка списка доменов: доступность, ИКС, SSL, зеркала.",
  schema: z.object({
    domains: z.array(z.string().min(1).max(255)).min(1).max(500),
    checks: z
      .array(z.enum(["domain_facts", "mirrors", "ssl", "index"]))
      .default(["domain_facts", "ssl"]),
  }),
  buildUnits(input) {
    // `index` — платная SERP-оценка, поэтому входит в смету отдельной строкой.
    const serpQueries = input.checks.includes("index") ? input.domains.length : 0;
    return [
      {
        kind: "domain_fact_check",
        payload: { domains: input.domains, checks: input.checks },
        laneContext: {},
        costEstimate:
          creditsFor("tech.url", input.domains.length) +
          (serpQueries > 0 ? creditsFor("serp.query", serpQueries) : 0),
      },
    ];
  },
});

export const cannibalization = defineTool({
  id: "cannibalization",
  specId: "F-T2-07",
  tier: "T2",
  titleRu: "Каннибализация",
  descriptionRu: "Несколько наших URL в ТОП по запросу, смены ranking_url, конфликтующие target.",
  schema: z.object({
    projectId: uuidSchema,
    keywordSetId: uuidSchema.optional(),
    windowDays: limitSchema(1, 180).default(28),
  }),
  buildUnits(input) {
    return [
      {
        kind: "cannibalization",
        payload: input,
        laneContext: {},
        costEstimate: 0,
      },
    ];
  },
});

/** = CLUSTER_BY_TOP_LIMITS.maxPhrases в worker-обработчике. */
const CLUSTER_MAX_PHRASES = 1_000;

export const clusterByTop = defineTool({
  id: "cluster_by_top",
  specId: "F-T2-08",
  tier: "T2",
  titleRu: "Кластеризация по ТОП",
  descriptionRu: "Кластеры по пересечению TOP-10 (soft/hard) с лидером по частотности.",
  schema: z.object({
    projectId: uuidSchema,
    keywordSetId: uuidSchema,
    method: z.enum(["soft", "hard"]).default("soft"),
    threshold: z.int().min(1).max(10).default(3),
    region: regionSchema,
    device: deviceSchema,
    engine: serpEngineSchema.default("yandex"),
    serpMethod: methodSchema.default("auto"),
    depth: depthSchema(10, 100).default(10),
  }),
  buildUnits(input, ctx) {
    // Кредиты — «по уникальным новым SERP» (§F-T2-08). Кэш 24ч на этапе
    // постановки не виден, поэтому резерв считается по всем фразам набора —
    // ровно так же, как serp_collect резервирует по числу запросов.
    const phraseCount = ctx.keywordSetSize;
    if (phraseCount === undefined) {
      throw new ToolInputError("cluster_by_top", [
        "нужно число фраз набора (ctx.keywordSetSize): набор разрешается до постановки запуска",
      ]);
    }
    if (phraseCount < 1) {
      throw new ToolInputError("cluster_by_top", ["набор фраз пуст"]);
    }
    if (phraseCount > CLUSTER_MAX_PHRASES) {
      throw new ToolInputError("cluster_by_top", [
        `слишком много фраз в наборе (${phraseCount} > ${CLUSTER_MAX_PHRASES})`,
      ]);
    }
    return [
      {
        kind: "cluster_by_top",
        payload: input,
        laneContext: input.serpMethod === "auto" ? {} : { method: input.serpMethod },
        costEstimate: creditsFor("serp.query", phraseCount),
      },
    ];
  },
});

export const queryAnalysis = defineTool({
  id: "query_analysis",
  specId: "F-T2-09",
  tier: "T2",
  titleRu: "Анализ спроса (интент)",
  descriptionRu:
    "Интент, коммерциализация, геозависимость, локализация, конкурентность и тематический словарь по фразам.",
  schema: z
    .object({
      projectId: uuidSchema,
      /** Явный список фраз; если не задан — берутся фразы набора. */
      phrases: phrasesSchema(200).optional(),
      keywordSetId: uuidSchema.optional(),
      region: regionSchema,
      /** Второй регион для overlap TOP-10 (§17.2); без него гео-метрики = null. */
      compareRegion: regionSchema.optional(),
      device: deviceSchema,
      engine: serpEngineSchema.default("yandex"),
      serpMethod: methodSchema.default("auto"),
      useLlmFallback: z.boolean().default(false),
      llmModel: z.string().max(120).optional(),
    })
    .refine((input) => (input.phrases?.length ?? 0) > 0 || input.keywordSetId !== undefined, {
      message: "нужен phrases или keywordSetId",
    }),
  buildUnits(input, ctx) {
    if (input.useLlmFallback) {
      throw new ToolInputError("query_analysis", [
        "LLM-fallback интента не реализован: интент считается правилами (уберите useLlmFallback)",
      ]);
    }
    // Фразы из набора разрешаются до постановки запуска: без их числа
    // резерв SERP посчитать нельзя, а «бесплатный» старт недопустим.
    const phraseCount = input.phrases?.length ?? ctx.keywordSetSize;
    if (phraseCount === undefined) {
      throw new ToolInputError("query_analysis", [
        "нужно число фраз набора (ctx.keywordSetSize): набор разрешается до постановки запуска",
      ]);
    }
    if (phraseCount < 1) {
      throw new ToolInputError("query_analysis", ["список фраз пуст"]);
    }
    const regions = input.compareRegion ? 2 : 1;
    return [
      {
        kind: "query_analysis",
        payload: input,
        laneContext: {},
        costEstimate: creditsFor("serp.query", phraseCount * regions),
      },
    ];
  },
});

export const competitorSemantics = defineTool({
  id: "competitor_semantics",
  specId: "F-T2-10",
  tier: "T2",
  titleRu: "Семантика конкурента",
  descriptionRu:
    "Краул ≤500 страниц конкурента → n-граммы title/H1/анкоров → кандидаты фраз + частоты из кэша Wordstat.",
  schema: z.object({
    projectId: uuidSchema,
    competitorDomain: z.string().min(1).max(255),
    limit: limitSchema(50, 500).default(300),
    region: regionSchema,
    /** Новый сбор Wordstat: источника нет — флаг отклоняется, кэш читается всегда. */
    collectWordstat: z.boolean().default(false),
    minusWords: minusWordsSchema,
    /** Сохранить кандидатов набором фраз (keyword_sets/keywords). */
    saveAsSet: z.boolean().default(false),
  }),
  buildUnits(input) {
    if (input.collectWordstat) {
      throw new ToolInputError("competitor_semantics", [
        "сбор Wordstat недоступен (нет доступа к API): частоты берутся только из кэша, уберите collectWordstat",
      ]);
    }
    // Смета — по лимиту страниц краула: кэш на этапе постановки не виден,
    // поэтому резерв считается по всем страницам (как crawl).
    return [
      {
        kind: "competitor_semantics",
        payload: input,
        laneContext: {},
        costEstimate: creditsFor("crawl.page", input.limit),
      },
    ];
  },
});

export const optimizationScore = defineTool({
  id: "optimization_score",
  specId: "F-T2-11",
  tier: "T2",
  titleRu: "Оценка качества оптимизации",
  descriptionRu: "Правила + сравнение с медианой ТОП + per-page скор.",
  schema: z.object({
    projectId: uuidSchema,
    pairs: z
      .array(z.object({ url: z.url().max(2048), query: z.string().min(1).max(500) }))
      .min(1)
      .max(500),
    useSerpMedian: z.boolean().default(true),
    region: regionSchema.default("213"),
    device: deviceSchema,
    engine: serpEngineSchema.default("yandex"),
    renderJs: z.boolean().default(false),
  }),
  buildUnits(input) {
    return [
      {
        kind: "optimization_score",
        payload: input,
        laneContext: { renderJs: input.renderJs },
        // Краул страницы + (опционально) SERP под медиану ТОП.
        costEstimate:
          creditsFor("tech.url", input.pairs.length) +
          (input.useSerpMedian ? creditsFor("serp.query", input.pairs.length) : 0),
      },
    ];
  },
});

export const copywritingBrief = defineTool({
  id: "copywriting_brief",
  specId: "F-T2-12",
  tier: "T2",
  titleRu: "ТЗ на SEO-копирайтинг",
  descriptionRu: "ТОП-10 → корпус лемм, tf-idf, термины, объём, структура H2, подсветки.",
  schema: z.object({
    projectId: uuidSchema,
    queries: phrasesSchema(10),
    region: regionSchema,
    device: deviceSchema,
    engine: serpEngineSchema.default("yandex"),
    method: methodSchema.default("auto"),
    topDepth: depthSchema(10, 10).default(10),
    /** Наш URL: без него колонка «недоиспользован» остаётся null. */
    ourUrl: z.url().max(2048).optional(),
  }),
  buildUnits(input) {
    return [
      {
        kind: "tz_copywriting",
        payload: input,
        laneContext:
          input.engine === "google" || input.method === "browser"
            ? { method: "browser" }
            : input.method === "cloud"
              ? { method: "cloud" }
              : {},
        costEstimate: creditsFor("serp.query", input.queries.length) + creditsFor("crawl.page", 100),
      },
    ];
  },
});

export const htmlEditor = defineTool({
  id: "html_editor",
  specId: "F-T2-13",
  tier: "T2",
  titleRu: "Визуальный HTML-редактор",
  descriptionRu: "Очистка HTML по whitelist тегов и атрибутов: XSS, Word-мусор, опасные URL.",
  schema: z
    .object({
      projectId: uuidSchema.optional(),
      url: z.url().max(2048).optional(),
      html: z.string().min(1).max(5 * 1024 * 1024).optional(),
      text: z.string().min(1).max(5 * 1024 * 1024).optional(),
    })
    .refine((value) => Boolean(value.html) !== Boolean(value.text), {
      message: "exactly one of html|text is required",
    }),
  buildUnits(input, ctx) {
    return [
      {
        kind: "tool_run",
        payload: {
          toolId: "html_editor",
          projectId: input.projectId ?? ctx.projectId,
          url: input.url ?? null,
          html: input.html ?? null,
          text: input.text ?? null,
        },
        laneContext: {},
        costEstimate: 0,
      },
    ];
  },
});

export const fullDiagnostics = defineTool({
  id: "full_diagnostics",
  specId: "F-T2-14",
  tier: "T2",
  titleRu: "Полная диагностика",
  descriptionRu: "Сценарий: краул, все проверки, скоры, TO DO и отчёт.",
  schema: fullDiagnosticsInputSchema,
  buildUnits(input, ctx) {
    const plan = buildPipelinePlan("full_diagnostics", input, ctx);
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

export const mirrorsSubdomains = defineTool({
  id: "mirrors_subdomains",
  specId: "F-T2-15",
  tier: "T2",
  titleRu: "Зеркала и поддомены",
  descriptionRu: "Проверка зеркал (http/https × www) и поддоменов через crt.sh.",
  schema: z.object({
    domain: z.string().min(1).max(255),
    checkMirrors: z.boolean().default(true),
    checkSubdomains: z.boolean().default(true),
    checkIndex: z.boolean().default(false),
    /** Лимит имён из CT: столько же проверок заложено в смету (§17.6). */
    maxSubdomains: limitSchema(10, 1_000).default(100),
  }),
  buildUnits(input) {
    const units: ToolUnitDraft[] = [];
    if (input.checkMirrors) {
      units.push({
        kind: "mirrors_check",
        payload: input,
        laneContext: {},
        // §17.5: четыре варианта http/https × www/non-www.
        costEstimate: creditsFor("mirror.check", 4),
      });
    }
    if (input.checkSubdomains) {
      units.push({
        kind: "subdomains_enum",
        payload: input,
        laneContext: {},
        // Объём CT неизвестен на момент плана: смета по лимиту, работа тоже.
        costEstimate: creditsFor("subdomain.check", input.maxSubdomains),
      });
    }
    return units.length > 0
      ? units
      : [
          {
            kind: "mirrors_check",
            payload: input,
            laneContext: {},
            costEstimate: creditsFor("mirror.check", 4),
          },
        ];
  },
});

export const extraAuditCategories = defineTool({
  id: "extra_audit_categories",
  specId: "F-T2-16",
  tier: "T2",
  titleRu: "Доп. аудит-категории",
  descriptionRu: "Статический WCAG, per-page perf без PSI, hreflang, social-разметка.",
  schema: z.object({
    projectId: uuidSchema,
    runId: uuidSchema,
    categories: z.array(z.enum(["a11y", "perf", "hreflang", "images", "outlinks", "social", "semantic"])).min(1).default(["a11y", "perf", "hreflang", "social"]),
  }),
  buildUnits(input) {
    // Кредиты 0: аудит идёт по evidence уже оплаченного краула, сети нет (§17.22).
    return [
      {
        kind: "extra_audit",
        payload: {
          runId: input.runId,
          categories: input.categories,
        },
        laneContext: {},
        costEstimate: 0,
      },
    ];
  },
});

export const yandexFilters = defineTool({
  id: "yandex_filters",
  specId: "F-T2-17",
  tier: "T2",
  titleRu: "Фильтры Яндекса: панель признаков",
  descriptionRu: "Признаки Баден-Бадена, переоптимизации, АГС и выпадения — без диагноза.",
  schema: z.object({
    projectId: uuidSchema,
    urls: urlsSchema(100).optional(),
    periodDays: limitSchema(7, 365).default(28),
  }),
  buildUnits(input) {
    return [{ kind: "filters_check", payload: input, laneContext: {}, costEstimate: 0 }];
  },
});

export const neuroSpotCheck = defineTool({
  id: "neuro_spot_check",
  specId: "F-T2-18",
  tier: "T2",
  titleRu: "Нейро-проверка (spot-check)",
  descriptionRu: "Разовая проверка появляемости сайта/бренда в нейроответах.",
  schema: z.object({
    projectId: uuidSchema,
    promptSetId: uuidSchema.optional(),
    prompts: z.array(z.string().min(1).max(2000)).min(1).max(20).optional(),
    engines: z.array(neuroEngineSchema).min(1).max(NEURO_ENGINE_LIMIT),
    region: regionSchema,
    language: z.string().min(2).max(10).default("ru"),
    /** Серия повторов промпта (1–25): видимость = доля попаданий + инт. Уилсона. */
    repeats: limitSchema(1, 25).default(1),
  }),
  buildUnits(input, ctx) {
    // §13.3: сессия резолвится на (purpose, engine, scope), поэтому каждый
    // движок — отдельный unit со своим `neuroEngine`; иначе один запуск
    // тянул бы одну сессию на все движки.
    // Промпты режутся на чанки по 20: длинный набор идёт несколькими unit-джобами,
    // а не молча проверяется только первыми 20. Если набор задан без списка
    // промптов, число берётся из ctx.promptSetSize, иначе резерв по верхней границе.
    const promptCount = input.prompts?.length ?? ctx.promptSetSize ?? 20;
    const chunkSize = 20;
    const chunks = Math.max(1, Math.ceil(promptCount / chunkSize));
    const units: ToolUnitDraft[] = [];
    let unitIndex = 0;
    for (const engine of input.engines) {
      for (let chunk = 0; chunk < chunks; chunk += 1) {
        const offset = chunk * chunkSize;
        const size = Math.max(0, Math.min(chunkSize, promptCount - offset));
        if (size === 0) continue;
        units.push({
          kind: "neuro_check" as const,
          // `engine` — для группировки очереди и лимита «1 запрос/движок» (§13.4).
          payload: {
            ...input,
            engine,
            engines: [engine],
            promptOffset: offset,
            promptLimit: chunkSize,
          },
          neuroEngine: engine,
          laneContext: {},
          costEstimate: creditsFor("neuro.check", size * input.repeats),
          unitIndex: unitIndex++,
        });
      }
    }
    return units;
  },
});

export const neuroMonitoring = defineTool({
  id: "neuro_monitoring",
  specId: "F-T2-19",
  tier: "T2",
  titleRu: "Нейро-мониторинг",
  descriptionRu: "Регулярные проверки, накопленная база, метрики, динамика, GEO Rank.",
  schema: neuroMonitoringInputSchema,
  buildUnits(input, ctx) {
    const plan = buildPipelinePlan("neuro_monitoring", input, ctx);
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

export const monitoring = defineTool({
  id: "monitoring",
  specId: "F-T2-20",
  tier: "T2",
  titleRu: "Мониторинг",
  descriptionRu: "Сводка проекта: позиции, нейро, индексация, трафик, конкуренты, фильтры.",
  schema: monitoringInputSchema,
  buildUnits(input, ctx) {
    const plan = buildPipelinePlan("monitoring", input, ctx);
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

export const seoTagsByQuery = defineTool({
  id: "seo_tags_by_query",
  specId: "F-T2-21",
  tier: "T2",
  titleRu: "SEO-теги по запросу",
  descriptionRu: "ТОП-URL по запросу → теги и проверки по полученным URL.",
  schema: seoTagsByQueryInputSchema,
  buildUnits(input, ctx) {
    const plan = buildPipelinePlan("seo_tags_by_query", input, ctx);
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

export const psiBulk = defineTool({
  id: "psi_bulk",
  specId: "F-T2-22",
  tier: "T2",
  titleRu: "Массовая проверка PageSpeed",
  descriptionRu:
    "PageSpeed Insights v5 для списка URL (или топа страниц краула): scores, LCP/CLS/INP, lab+field.",
  schema: z.object({
    projectId: uuidSchema.optional(),
    urls: urlsSchema(50).optional(),
    strategy: z.enum(["mobile", "desktop"]).default("mobile"),
    /** Из краула текущего run, если urls не задан. */
    fromCrawl: z.boolean().default(true),
    crawlLimit: limitSchema(1, 50).default(10),
  }),
  buildUnits(input, ctx) {
    const explicit = input.urls ?? [];
    if (explicit.length === 0 && !input.fromCrawl) {
      throw new ToolInputError("psi_bulk", ["Задайте urls или fromCrawl=true (взять страницы из краула)"]);
    }
    // Один unit на весь список: PSI API по одному URL за вызов, но они
    // обрабатываются в handler последовательно с честными ошибками по URL.
    return [
      {
        kind: "psi_bulk",
        payload: {
          projectId: input.projectId ?? ctx.projectId,
          urls: explicit,
          strategy: input.strategy,
          fromCrawl: input.fromCrawl,
          crawlLimit: input.crawlLimit,
        },
        laneContext: {},
        costEstimate: creditsFor(
          "psi.url",
          explicit.length > 0 ? explicit.length : input.crawlLimit,
        ),
      },
    ];
  },
});

export const spellerCheck = defineTool({
  id: "speller_check",
  specId: "F-T2-24",
  tier: "T2",
  titleRu: "Проверка орфографии",
  descriptionRu:
    "Яндекс.Спеллер по страницам сайта (из списка URL или краула): опечатки с вариантами замены.",
  schema: z.object({
    projectId: uuidSchema.optional(),
    urls: urlsSchema(50).optional(),
    /** Взять страницы из краула текущего run, если urls не задан. */
    fromCrawl: z.boolean().default(true),
    crawlLimit: limitSchema(1, 50).default(10),
    lang: z.enum(["ru", "en", "ru,en"]).default("ru"),
  }),
  buildUnits(input, ctx) {
    const explicit = input.urls ?? [];
    if (explicit.length === 0 && !input.fromCrawl) {
      throw new ToolInputError("speller_check", [
        "Задайте urls или fromCrawl=true (взять страницы из краула)",
      ]);
    }
    return [
      {
        kind: "speller_check",
        payload: {
          projectId: input.projectId ?? ctx.projectId,
          urls: explicit,
          fromCrawl: input.fromCrawl,
          crawlLimit: input.crawlLimit,
          lang: input.lang,
        },
        laneContext: {},
        costEstimate: creditsFor(
          "speller.page",
          explicit.length > 0 ? explicit.length : input.crawlLimit,
        ),
      },
    ];
  },
});

/**
 * F-T3-05 `languagetool_check`: орфография, грамматика и стиль через LanguageTool.
 * В отличие от `speller_check` (Яндекс.Спеллер, только опечатки) даёт тип проблемы,
 * правило и стилистические подсказки; работает с публичным API или self-hosted
 * экземпляром (`LANGUAGETOOL_BASE_URL`), поэтому остаётся доступным там, где
 * публичный API блокируется сетью оператора.
 */
export const languageToolCheck = defineTool({
  id: "languagetool_check",
  specId: "F-T3-05",
  tier: "T2",
  titleRu: "Орфография и стиль (LanguageTool)",
  descriptionRu:
    "LanguageTool по страницам сайта (из списка URL или краула): опечатки, грамматика, " +
    "пунктуация и стилевые подсказки с типом проблемы и вариантами замены.",
  schema: z.object({
    projectId: uuidSchema.optional(),
    urls: urlsSchema(50).optional(),
    /** Взять страницы из краула текущего run, если urls не задан. */
    fromCrawl: z.boolean().default(true),
    crawlLimit: limitSchema(1, 50).default(10),
    lang: z.string().min(2).max(16).default("ru"),
  }),
  buildUnits(input, ctx) {
    const explicit = input.urls ?? [];
    if (explicit.length === 0 && !input.fromCrawl) {
      throw new ToolInputError("languagetool_check", [
        "Задайте urls или fromCrawl=true (взять страницы из краула)",
      ]);
    }
    return [
      {
        kind: "languagetool_check",
        payload: {
          projectId: input.projectId ?? ctx.projectId,
          urls: explicit,
          fromCrawl: input.fromCrawl,
          crawlLimit: input.crawlLimit,
          lang: input.lang,
        },
        laneContext: {},
        costEstimate: creditsFor(
          "languagetool.page",
          explicit.length > 0 ? explicit.length : input.crawlLimit,
        ),
      },
    ];
  },
});

export const aiBotLogs = defineTool({
  id: "ai_bot_logs",
  specId: "F-T2-25",  tier: "T2",
  titleRu: "Активность AI-ботов (анализ логов)",
  descriptionRu:
    "Парсинг логов веб-сервера (.log/.gz) — реальная частота сканирования сайта ИИ-ботами (GPTBot, ClaudeBot, PerplexityBot и др.). 0 кредитов: локальная обработка.",
  schema: z.object({
    projectId: uuidSchema,
    /** Только ID загруженного файла проекта; серверный путь не принимается. */
    importFileId: uuidSchema,
  }).strict(),
  buildUnits(input) {
    return [
      {
        kind: "ai_bot_logs" as const,
        payload: {
          projectId: input.projectId,
          importFileId: input.importFileId,
        },
        laneContext: {},
        costEstimate: 0,
      },
    ];
  },
});

export const semanticSimilarity = defineTool({
  id: "semantic_similarity",
  specId: "F-T2-26",
  tier: "T2",
  titleRu: "Семантическая близость страниц",
  descriptionRu:
    "Эмбеддинги страниц последнего краула → pgvector-кластеры похожих по смыслу URL (каннибализация по содержанию). 0 кредитов при локальном провайдере.",
  schema: z.object({
    projectId: uuidSchema,
    runId: uuidSchema.optional(),
    threshold: z.number().min(0.5).max(1).optional(),
  }).strict(),
  buildUnits(input) {
    return [
      {
        kind: "semantic_similarity" as const,
        payload: {
          projectId: input.projectId,
          ...(input.runId ? { runId: input.runId } : {}),
          ...(input.threshold !== undefined ? { threshold: input.threshold } : {}),
        },
        laneContext: {},
        costEstimate: 0,
      },
    ];
  },
});

export const sourceGap = defineTool({
  id: "source_gap",
  specId: "F-T2-27",
  tier: "T2",
  titleRu: "Пробелы в источниках ИИ-ответов",
  descriptionRu:
    "Домены, на которые ссылаются нейросети в промптах без упоминания бренда: карта аутрича, CSV. 0 кредитов.",
  schema: z.object({
    projectId: uuidSchema,
    periodDays: limitSchema(1, 180).default(30),
    engines: z.array(neuroEngineSchema).max(NEURO_ENGINE_LIMIT).optional(),
    promptSetId: uuidSchema.optional(),
    minAppearances: limitSchema(1, 50).default(2),
    limit: limitSchema(1, 100).default(20),
    /** Создать задачи плана работ по найденным пробелам (замкнутый цикл). */
    createActions: z.boolean().default(false),
  }).strict(),
  buildUnits(input) {
    return [
      {
        kind: "tool_run",
        payload: {
          toolId: "source_gap",
          projectId: input.projectId,
          periodDays: input.periodDays,
          ...(input.engines ? { engines: input.engines } : {}),
          ...(input.promptSetId ? { promptSetId: input.promptSetId } : {}),
          minAppearances: input.minAppearances,
          limit: input.limit,
          createActions: input.createActions,
        },
        laneContext: {},
        costEstimate: 0,
      },
    ];
  },
});

export const promptResearch = defineTool({
  id: "prompt_research",
  specId: "F-T2-29",
  tier: "T2",
  titleRu: "Промпты для GEO из ядра",
  descriptionRu:
    "Семантическое ядро → промпты для ИИ-ассистентов по шаблонам интента, кластеры по леммам, вес из кэша Wordstat, CSV; опционально сохранить набор промптов. 0 кредитов.",
  schema: z.object({
    projectId: uuidSchema,
    keywordSetId: uuidSchema,
    region: regionSchema.default("213"),
    brand: z.string().trim().min(1).max(100).optional(),
    promptsPerCluster: limitSchema(1, 20).default(5),
    saveAsSet: z.boolean().default(false),
    setName: z.string().trim().min(1).max(200).optional(),
  }).strict(),
  buildUnits(input) {
    return [
      {
        kind: "tool_run",
        payload: { toolId: "prompt_research", ...input },
        laneContext: {},
        costEstimate: 0,
      },
    ];
  },
});

export const brandPerception = defineTool({
  id: "brand_perception",
  specId: "F-T2-30",
  tier: "T2",
  titleRu: "Восприятие бренда в ответах ИИ",
  descriptionRu:
    "Тезисы о бренде из сохранённых ответов ИИ с тоном, повторами и движками; агрегат тональности и аспектов. Эвристика без LLM, CSV. 0 кредитов.",
  schema: z.object({
    projectId: uuidSchema,
    periodDays: limitSchema(1, 180).default(30),
    engines: z.array(neuroEngineSchema).max(NEURO_ENGINE_LIMIT).optional(),
    minMentions: limitSchema(1, 10).default(1),
    limit: limitSchema(1, 100).default(50),
  }).strict(),
  buildUnits(input) {
    return [
      {
        kind: "tool_run",
        payload: { toolId: "brand_perception", ...input },
        laneContext: {},
        costEstimate: 0,
      },
    ];
  },
});

export const actionImpact = defineTool({
  id: "action_impact",
  specId: "F-T2-28",
  tier: "T2",
  titleRu: "Эффект действий проекта",
  descriptionRu:
    "Для каждой аннотации проекта (правка, релиз, кампания) сравнивает позиции, нейро-видимость и трафик до/после: дельты, честные «н/д», CSV. 0 кредитов.",
  schema: z.object({
    projectId: uuidSchema,
    periodDays: limitSchema(1, 365).default(90),
    windowDays: limitSchema(1, 30).default(14),
    limit: limitSchema(1, 50).default(20),
  }).strict(),
  buildUnits(input) {
    return [
      {
        kind: "tool_run",
        payload: { toolId: "action_impact", ...input },
        laneContext: {},
        costEstimate: 0,
      },
    ];
  },
});

export const T2_TOOLS = [
  serpPositionCheck,
  serpTop,
  serpMetrics,
  competitorsDiscovery,
  indexCheck,
  indexSubmit,
  bulkSiteAnalysis,
  cannibalization,
  clusterByTop,
  queryAnalysis,
  competitorSemantics,
  optimizationScore,
  copywritingBrief,
  htmlEditor,
  fullDiagnostics,
  mirrorsSubdomains,
  extraAuditCategories,
  yandexFilters,
  neuroSpotCheck,
  neuroMonitoring,
  monitoring,
  seoTagsByQuery,
  psiBulk,
  spellerCheck,
  languageToolCheck,
  aiBotLogs,
  semanticSimilarity,
  sourceGap,
  actionImpact,
  promptResearch,
  brandPerception,
] as const;
