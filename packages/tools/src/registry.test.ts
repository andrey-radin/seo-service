import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  TOOLS,
  ToolInputError,
  ToolNotFoundError,
  buildToolUnits,
  getTool,
  listPipelines,
  listTools,
  validateToolInput,
  type ToolBuildContext,
} from "./index";

const CTX: ToolBuildContext = { projectId: null };
const PROJECT = randomUUID();

describe("tool registry (§15)", () => {
  it("registers T1 and T2 tools with unique ids", () => {
    const ids = TOOLS.map((tool) => tool.id);
    expect(ids.length).toBeGreaterThanOrEqual(45);
    expect(new Set(ids).size).toBe(ids.length);
    expect(listTools()).toHaveLength(TOOLS.length);
    // Одна карточка ТЗ может содержать несколько инструментов (F-T1-20, F-T2-05).
    expect(new Set(TOOLS.map((tool) => tool.specId)).size).toBeGreaterThanOrEqual(40);
  });

  it("keeps tiers and traceability to spec cards", () => {
    for (const tool of listTools()) {
      expect(tool.tier).toMatch(/^T[123]$/);
      expect(tool.specId).toMatch(/^(?:F-T[123]-\d{2}|F-(?:CONTENT|GROWTH)-\d{2})$/);
      expect(tool.titleRu.length).toBeGreaterThan(0);
    }
  });

  it("throws for unknown tool ids", () => {
    expect(() => getTool("nope")).toThrow(ToolNotFoundError);
    expect(() => buildToolUnits("nope", {}, CTX)).toThrow(ToolNotFoundError);
  });

  it("reports validation issues instead of throwing in forms", () => {
    const invalid = validateToolInput("serp_top", { queries: [] });
    expect(invalid.success).toBe(false);
    expect(invalid.issues.length).toBeGreaterThan(0);

    const valid = validateToolInput("wordstat_collect", {
      phrases: ["купить котёл"],
      region: "213",
    });
    expect(valid).toEqual({ success: true, issues: [] });
  });

  it("throws ToolInputError with field paths for invalid input", () => {
    try {
      buildToolUnits("serp_top", { queries: [] }, CTX);
      throw new Error("expected ToolInputError");
    } catch (error) {
      expect(error).toBeInstanceOf(ToolInputError);
      const issues = (error as ToolInputError).issues;
      expect(issues.some((issue) => issue.startsWith("queries"))).toBe(true);
    }
  });
});

describe("tool unit builders", () => {
  it("builds one unit per wordstat phrase", () => {
    const plan = buildToolUnits(
      "wordstat_collect",
      { phrases: ["купить котёл", "котёл цена", "монтаж котла"], region: "213" },
      CTX,
    );
    expect(plan.units).toHaveLength(1);
    expect(plan.units[0]!.kind).toBe("wordstat_collect");
    expect(plan.units[0]!.costEstimate).toBe(3);
    expect(plan.creditsTotal).toBe(3);
    expect(plan.units[0]!.unitIndex).toBe(0);
  });

  it("prices crawl per page", () => {
    const plan = buildToolUnits(
      "site_structure",
      { url: "https://example.ru/", limit: 500 },
      CTX,
    );
    expect(plan.units[0]!.costEstimate).toBe(50);
    expect(plan.units[0]!.laneContext.renderJs).toBe(false);
  });

  it("fans out SERP queries with unit indexes and per-query depth price", () => {
    const plan = buildToolUnits(
      "serp_top",
      { queries: ["купить котёл", "котёл цена"], region: "213", depth: 20 },
      CTX,
    );
    expect(plan.units).toHaveLength(2);
    expect(plan.units.map((unit) => unit.unitIndex)).toEqual([0, 1]);
    expect(plan.units.map((unit) => unit.costEstimate)).toEqual([2, 2]);
    expect(plan.creditsTotal).toBe(4);
    expect(plan.units[0]!.payload.query).toBe("купить котёл");
  });

  it("собирает competitor_discovery в одну unit-джобу со сметой по фразам", () => {
    const plan = buildToolUnits(
      "competitors_discovery",
      { projectId: PROJECT, queries: ["купить котёл", "котёл цена", "монтаж котла"], region: "213" },
      CTX,
    );
    expect(plan.units).toHaveLength(1);
    expect(plan.units[0]!.kind).toBe("competitor_discovery");
    expect(plan.units[0]!.costEstimate).toBe(3);
    expect(plan.units[0]!.payload.queries).toEqual([
      "купить котёл",
      "котёл цена",
      "монтаж котла",
    ]);
    // per-query payload.query не создаётся: агрегаты считаются по объединению.
    expect(plan.units[0]!.payload.query).toBeUndefined();
  });

  it("bulk_site_analysis: одна unit-джоба, index входит в смету отдельно", () => {
    const withoutIndex = buildToolUnits(
      "bulk_site_analysis",
      { domains: ["a.com", "b.com", "c.com"], checks: ["domain_facts", "ssl"] },
      CTX,
    );
    expect(withoutIndex.units).toHaveLength(1);
    expect(withoutIndex.units[0]!.kind).toBe("domain_fact_check");
    // tech.url (0.1) × 3, без платного SERP.
    expect(withoutIndex.creditsTotal).toBeCloseTo(0.3, 5);

    const withIndex = buildToolUnits(
      "bulk_site_analysis",
      { domains: ["a.com", "b.com", "c.com"], checks: ["ssl", "index"] },
      CTX,
    );
    // tech.url × 3 + serp.query × 3: оценка индексации платная и видна в смете.
    expect(withIndex.creditsTotal).toBeGreaterThan(withoutIndex.creditsTotal);
    expect(withIndex.units[0]!.costEstimate).toBe(withIndex.creditsTotal);
  });

  it("cannibalization: одна unit-джоба по имеющимся данным, смета 0", () => {
    const plan = buildToolUnits("cannibalization", { projectId: PROJECT, windowDays: 28 }, CTX);
    expect(plan.units).toHaveLength(1);
    expect(plan.units[0]!.kind).toBe("cannibalization");
    expect(plan.units[0]!.costEstimate).toBe(0);
    expect(plan.creditsTotal).toBe(0);
  });

  it("cluster_by_top: смета по числу фраз набора", () => {
    const plan = buildToolUnits(
      "cluster_by_top",
      { projectId: PROJECT, keywordSetId: randomUUID(), region: "213" },
      { ...CTX, keywordSetSize: 5 },
    );
    expect(plan.units).toHaveLength(1);
    expect(plan.units[0]!.kind).toBe("cluster_by_top");
    expect(plan.units[0]!.costEstimate).toBe(5);
    expect(plan.creditsTotal).toBe(5);
  });

  it("cluster_by_top: без разрешённого набора смету не посчитать", () => {
    expect(() =>
      buildToolUnits(
        "cluster_by_top",
        { projectId: PROJECT, keywordSetId: randomUUID(), region: "213" },
        CTX,
      ),
    ).toThrow(ToolInputError);
  });

  it("query_analysis: смета по фразам и числу регионов", () => {
    const oneRegion = buildToolUnits(
      "query_analysis",
      { projectId: PROJECT, phrases: ["a", "b", "c"], region: "213" },
      CTX,
    );
    expect(oneRegion.units[0]!.kind).toBe("query_analysis");
    expect(oneRegion.units[0]!.costEstimate).toBe(3);

    const twoRegions = buildToolUnits(
      "query_analysis",
      { projectId: PROJECT, phrases: ["a", "b", "c"], region: "213", compareRegion: "2" },
      CTX,
    );
    expect(twoRegions.units[0]!.costEstimate).toBe(6);
  });

  it("query_analysis: набор без phrases считает смету по ctx.keywordSetSize", () => {
    const plan = buildToolUnits(
      "query_analysis",
      { projectId: PROJECT, keywordSetId: randomUUID(), region: "213" },
      { ...CTX, keywordSetSize: 4 },
    );
    expect(plan.units[0]!.costEstimate).toBe(4);
    expect(() =>
      buildToolUnits(
        "query_analysis",
        { projectId: PROJECT, keywordSetId: randomUUID(), region: "213" },
        CTX,
      ),
    ).toThrow(ToolInputError);
  });

  it("query_analysis: LLM-fallback интента не реализован — явная ошибка", () => {
    expect(() =>
      buildToolUnits(
        "query_analysis",
        {
          projectId: PROJECT,
          phrases: ["a"],
          region: "213",
          useLlmFallback: true,
        },
        CTX,
      ),
    ).toThrow(ToolInputError);
  });

  it("competitor_semantics: смета по лимиту страниц краула", () => {
    const plan = buildToolUnits(
      "competitor_semantics",
      { projectId: PROJECT, competitorDomain: "comp.test", region: "213", limit: 50 },
      CTX,
    );
    expect(plan.units).toHaveLength(1);
    expect(plan.units[0]!.kind).toBe("competitor_semantics");
    // 0.1 кредита за страницу × 50.
    expect(plan.units[0]!.costEstimate).toBe(5);

    const defaults = buildToolUnits(
      "competitor_semantics",
      { projectId: PROJECT, competitorDomain: "comp.test", region: "213" },
      CTX,
    );
    // Лимит по умолчанию — 300 страниц.
    expect(defaults.units[0]!.costEstimate).toBe(30);
    expect(defaults.units[0]!.payload).toMatchObject({ limit: 300, saveAsSet: false });
  });

  it("competitor_semantics: сбор Wordstat недоступен — явная ошибка", () => {
    expect(() =>
      buildToolUnits(
        "competitor_semantics",
        {
          projectId: PROJECT,
          competitorDomain: "comp.test",
          region: "213",
          collectWordstat: true,
        },
        CTX,
      ),
    ).toThrow(ToolInputError);
  });

  it("competitor_semantics: лимит страниц вне 50..500 отклоняется схемой", () => {
    expect(() =>
      buildToolUnits(
        "competitor_semantics",
        { projectId: PROJECT, competitorDomain: "comp.test", region: "213", limit: 10 },
        CTX,
      ),
    ).toThrow(ToolInputError);
  });

  it("optimization_score: краул пары + опциональный SERP под медиану ТОП", () => {
    const pairs = [{ url: "https://site.test/page", query: "seo audit" }];
    const withMedian = buildToolUnits(
      "optimization_score",
      { projectId: PROJECT, pairs, useSerpMedian: true },
      CTX,
    );
    expect(withMedian.units).toHaveLength(1);
    expect(withMedian.units[0]!.kind).toBe("optimization_score");
    // 0.1 за краул пары + 1 за SERP.
    expect(withMedian.units[0]!.costEstimate).toBe(1.1);
    expect(withMedian.units[0]!.payload).toMatchObject({ region: "213", device: "desktop" });

    const withoutMedian = buildToolUnits(
      "optimization_score",
      { projectId: PROJECT, pairs, useSerpMedian: false },
      CTX,
    );
    expect(withoutMedian.units[0]!.costEstimate).toBe(0.1);
  });

  it("copywriting_brief: SERP по запросам + краул ТОП в одной unit-джобе", () => {
    const plan = buildToolUnits(
      "copywriting_brief",
      {
        projectId: PROJECT,
        queries: ["монтаж штор", "шторы под ключ"],
        region: "213",
        ourUrl: "https://site.test/shtory",
      },
      CTX,
    );
    expect(plan.units).toHaveLength(1);
    expect(plan.units[0]!.kind).toBe("tz_copywriting");
    // 1 кредит за SERP × 2 запроса + 0.1 за страницу × 100 страниц краула.
    expect(plan.units[0]!.costEstimate).toBe(12);
    expect(plan.units[0]!.payload).toMatchObject({
      ourUrl: "https://site.test/shtory",
      topDepth: 10,
    });
    expect(plan.units[0]!.laneContext).toEqual({});
  });

  it("copywriting_brief: без нашего URL работает, битый URL отклоняется", () => {
    const plan = buildToolUnits(
      "copywriting_brief",
      { projectId: PROJECT, queries: ["монтаж штор"], region: "213" },
      CTX,
    );
    expect(plan.units[0]!.payload.ourUrl).toBeUndefined();

    expect(() =>
      buildToolUnits(
        "copywriting_brief",
        { projectId: PROJECT, queries: ["монтаж штор"], region: "213", ourUrl: "не-url" },
        CTX,
      ),
    ).toThrow(ToolInputError);
  });

  it("html_editor: нулевая смета и ровно один вход (html|text)", () => {
    const plan = buildToolUnits(
      "html_editor",
      { html: "<p onclick=\"x\">a</p>" },
      CTX,
    );
    expect(plan.units).toHaveLength(1);
    expect(plan.units[0]!.kind).toBe("tool_run");
    expect(plan.units[0]!.costEstimate).toBe(0);
    expect(plan.units[0]!.payload).toMatchObject({
      toolId: "html_editor",
      html: "<p onclick=\"x\">a</p>",
      text: null,
      url: null,
    });

    const textPlan = buildToolUnits("html_editor", { text: "просто текст" }, CTX);
    expect(textPlan.units[0]!.payload.html).toBeNull();

    expect(() => buildToolUnits("html_editor", {}, CTX)).toThrow(ToolInputError);
    expect(() =>
      buildToolUnits("html_editor", { html: "<p>a</p>", text: "a" }, CTX),
    ).toThrow(ToolInputError);
  });

  it("prices neuro checks per engine and prompt", () => {
    const plan = buildToolUnits(
      "neuro_spot_check",
      {
        projectId: PROJECT,
        prompts: ["что такое котёл", "лучший котёл"],
        engines: ["chatgpt", "yandex"],
        region: "213",
      },
      CTX,
    );
    // Сессия резолвится на (purpose, engine, scope), поэтому движок — отдельный
    // unit: один запуск не должен тянуть одну сессию на все движки (§13.2).
    expect(plan.units).toHaveLength(2);
    expect(plan.units.map((unit) => unit.neuroEngine)).toEqual(["chatgpt", "yandex"]);
    expect(plan.units.map((unit) => unit.payload.engines)).toEqual([["chatgpt"], ["yandex"]]);
    expect(plan.units.map((unit) => unit.payload.engine)).toEqual(["chatgpt", "yandex"]);
    expect(plan.units.every((unit) => unit.costEstimate === 4)).toBe(true);
    expect(plan.creditsTotal).toBe(8);
  });

  it("neuro_spot_check: набор без списка промптов резервирует по верхней границе", () => {
    const plan = buildToolUnits(
      "neuro_spot_check",
      { projectId: PROJECT, promptSetId: PROJECT, engines: ["yandex"], region: "213" },
      CTX,
    );
    expect(plan.units).toHaveLength(1);
    // §13.4: ≤20 промптов на движок. Не зная размер набора, резерв берём по 20,
    // а не по 1: «бесплатный» запуск обходил бы кредиты (§28.19).
    expect(plan.units[0]!.costEstimate).toBe(40);

    const withSize = buildToolUnits(
      "neuro_spot_check",
      { projectId: PROJECT, promptSetId: PROJECT, engines: ["yandex"], region: "213" },
      { ...CTX, promptSetSize: 5 },
    );
    expect(withSize.units[0]!.costEstimate).toBe(10);
  });

  it("neuro_spot_check: длинный набор режется на чанки по 20 с offset/limit", () => {
    const plan = buildToolUnits(
      "neuro_spot_check",
      { projectId: PROJECT, promptSetId: PROJECT, engines: ["yandex"], region: "213" },
      { ...CTX, promptSetSize: 45 },
    );
    expect(plan.units).toHaveLength(3);
    expect(plan.units.map((unit) => unit.payload.promptOffset)).toEqual([0, 20, 40]);
    expect(plan.units.map((unit) => unit.payload.promptLimit)).toEqual([20, 20, 20]);
    // Смета: 20+20+5 промптов × 2 кредита.
    expect(plan.units.map((unit) => unit.costEstimate)).toEqual([40, 40, 10]);
    expect(plan.creditsTotal).toBe(90);
    expect(plan.units.map((unit) => unit.unitIndex)).toEqual([0, 1, 2]);
  });

  it("neuro_monitoring: один orchestrator-unit, смета по проверкам, агрегат бесплатный", () => {
    const plan = buildToolUnits(
      "neuro_monitoring",
      {
        projectId: PROJECT,
        promptSetId: PROJECT,
        promptCount: 5,
        engines: ["yandex", "chatgpt"],
        schedule: "weekly",
        region: "213",
      },
      CTX,
    );
    expect(plan.units).toHaveLength(1);
    expect(plan.units[0]!.kind).toBe("pipeline_orchestrator");
    // 2 движка × 5 промптов × 2 кредита; aggregate и report — 0.
    expect(plan.creditsTotal).toBe(20);
  });

  it("monitoring: один orchestrator-unit, смета по отслеживаемым фразам, 6 шагов", () => {
    const plan = buildToolUnits(
      "monitoring",
      { projectId: PROJECT, region: "213", keywordCount: 10, method: "cloud" },
      CTX,
    );
    expect(plan.units).toHaveLength(1);
    expect(plan.units[0]!.kind).toBe("pipeline_orchestrator");
    expect(plan.units[0]!.payload.templateId).toBe("monitoring");
    // Трафик/ссылки/индексация/фильтры/агрегат/отчёт — 0; SERP — 10 фраз × 1 кредит.
    expect(plan.creditsTotal).toBe(10);
    expect(listPipelines().find((pipeline) => pipeline.id === "monitoring")?.stepCount).toBe(7);
  });

  it("seo_tags_by_query: один orchestrator-unit, смета по SERP-глубине, 3 шага", () => {
    const plan = buildToolUnits(
      "seo_tags_by_query",
      { projectId: PROJECT, queries: ["купить котёл"], region: "213", method: "cloud" },
      CTX,
    );
    expect(plan.units).toHaveLength(1);
    expect(plan.units[0]!.kind).toBe("pipeline_orchestrator");
    expect(plan.units[0]!.payload.templateId).toBe("seo_tags_by_query");
    expect(plan.creditsTotal).toBe(1);
    expect(listPipelines().find((pipeline) => pipeline.id === "seo_tags_by_query")?.stepCount).toBe(
      3,
    );
  });

  it("seo_article: один сервисный unit content_generate, смета — один вызов LLM", () => {
    const plan = buildToolUnits(
      "seo_article",
      {
        projectId: PROJECT,
        brand: "SEO-center",
        topic: "продвижение сайта в Москве",
        region: "213",
        semanticCore: ["продвижение сайта"],
      },
      CTX,
    );
    expect(plan.units).toHaveLength(1);
    expect(plan.units[0]!.kind).toBe("content_generate");
    expect(plan.units[0]!.payload.mode).toBe("article");
    expect(plan.creditsTotal).toBe(5);
    expect(getTool("seo_article").tier).toBe("T3");
  });

  it("geo_materials: один сервисный unit content_generate, режим geo", () => {
    const plan = buildToolUnits(
      "geo_materials",
      {
        projectId: PROJECT,
        brand: "SEO-center",
        topic: "продвижение сайта в Москве",
        region: "213",
        semanticCore: ["продвижение сайта"],
        count: 5,
        engines: ["chatgpt", "perplexity"],
      },
      CTX,
    );
    expect(plan.units).toHaveLength(1);
    expect(plan.units[0]!.kind).toBe("content_generate");
    expect(plan.units[0]!.payload.mode).toBe("geo");
    expect(plan.creditsTotal).toBe(5);
  });

  it("seo_metatags: один сервисный unit meta_tag_edit, смета — один вызов LLM", () => {
    const plan = buildToolUnits(
      "seo_metatags",
      {
        projectId: PROJECT,
        brand: "SEO-center",
        region: "213",
        pages: [{ url: "https://site.test/", queries: ["продвижение сайта"] }],
      },
      CTX,
    );
    expect(plan.units).toHaveLength(1);
    expect(plan.units[0]!.kind).toBe("meta_tag_edit");
    expect(plan.units[0]!.payload.pages).toHaveLength(1);
    expect(plan.creditsTotal).toBe(5);
    expect(getTool("seo_metatags").tier).toBe("T3");
    expect(getTool("seo_metatags").specId).toBe("F-T3-05");
  });

  it("seo_topics: один сервисный unit topics_generate, смета — один вызов LLM", () => {
    const plan = buildToolUnits(
      "seo_topics",
      {
        projectId: PROJECT,
        brand: "SEO-center",
        topic: "продвижение сайта",
        region: "213",
        count: 5,
        semanticCore: ["продвижение сайта"],
      },
      CTX,
    );
    expect(plan.units).toHaveLength(1);
    expect(plan.units[0]!.kind).toBe("topics_generate");
    expect(plan.units[0]!.payload.count).toBe(5);
    expect(plan.creditsTotal).toBe(5);
    expect(getTool("seo_topics").tier).toBe("T3");
    expect(getTool("seo_topics").specId).toBe("F-T3-03");
  });

  it("project_chat: read-only unit project_chat, смета — один вызов LLM", () => {
    const plan = buildToolUnits(
      "project_chat",
      { projectId: PROJECT, question: "Что не так с title?", topK: 8 },
      CTX,
    );
    expect(plan.units).toHaveLength(1);
    expect(plan.units[0]!.kind).toBe("project_chat");
    expect(plan.units[0]!.payload.question).toBe("Что не так с title?");
    expect(plan.units[0]!.payload.topK).toBe(8);
    expect(plan.creditsTotal).toBe(5);
    expect(getTool("project_chat").tier).toBe("T3");
  });

  it("uses the run project as fallback in payloads", () => {
    const plan = buildToolUnits(
      "suggest_collect",
      { phrases: ["котёл"], region: "213" },
      { projectId: PROJECT },
    );
    expect(plan.units[0]!.payload.projectId).toBe(PROJECT);
  });

  it("wraps scenario tools into a single orchestrator unit with the pipeline estimate", () => {
    const plan = buildToolUnits(
      "quick_audit",
      { url: "https://example.ru/", limit: 200, region: "213" },
      CTX,
    );
    expect(plan.units).toHaveLength(1);
    expect(plan.units[0]!.kind).toBe("pipeline_orchestrator");
    expect(plan.units[0]!.costEstimate).toBe(20);
    expect(plan.units[0]!.payload.templateId).toBe("quick_audit");
  });
});
