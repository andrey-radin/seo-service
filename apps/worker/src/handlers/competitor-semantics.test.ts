import { describe, expect, it } from "vitest";
import type { WordstatFrequencyRow } from "@seo/db";
import {
  COMPETITOR_SEMANTICS_LIMITS,
  competitorStartUrl,
  createCompetitorSemanticsHandler,
  type CompetitorSemanticsReport,
} from "./competitor-semantics";
import {
  createMemoryStore,
  createTestContext,
  htmlResponse,
  mapTransport,
  resolvePublic,
  type MemoryStoreState,
} from "./test-support";

/** F-T2-10: семантика конкурента на фейковом транспорте, без сети. */

const PROJECT = "11111111-1111-4111-8111-111111111111";

function page(title: string, h1: string, extra = ""): string {
  return (
    `<html lang="ru"><head><title>${title}</title></head>` +
    `<body><h1>${h1}</h1>${extra}</body></html>`
  );
}

const SITE: Record<string, ReturnType<typeof htmlResponse>> = {
  "https://comp.test/": htmlResponse(
    page(
      "Пластиковые окна под ключ",
      "Монтаж окон",
      '<a href="/a">Пластиковые окна</a><a href="/b">Монтаж окон</a>',
    ),
  ),
  "https://comp.test/a": htmlResponse(
    page("Пластиковые окна от производителя", "Монтаж окон"),
  ),
  "https://comp.test/b": htmlResponse(page("Цены", "Монтаж окон")),
};

function reportOf(state: MemoryStoreState, runId: string): CompetitorSemanticsReport {
  const report = state.manifests.get(runId)?.competitorSemantics;
  if (!report) throw new Error("manifest.competitorSemantics пуст");
  return report as CompetitorSemanticsReport;
}

function context(payload: Record<string, unknown> = {}, lane: "service" | "browser" = "service") {
  return createTestContext({
    kind: "competitor_semantics",
    lane,
    payload: {
      projectId: PROJECT,
      competitorDomain: "comp.test",
      region: "213",
      limit: 50,
      ...payload,
    },
  });
}

function frequencyRow(phrase: string, shows: number): WordstatFrequencyRow {
  return {
    phrase,
    region: "213",
    freqType: "exact",
    shows,
    collectedAt: new Date("2026-11-01"),
  };
}

describe("competitorStartUrl", () => {
  it("схема и путь отбрасываются, остаётся корень домена", () => {
    expect(competitorStartUrl("comp.test")).toBe("https://comp.test/");
    expect(competitorStartUrl("http://www.comp.test/path?x=1")).toBe("https://www.comp.test/");
  });

  it("домен без точки — validation", () => {
    expect(() => competitorStartUrl("localhost")).toThrowError(
      expect.objectContaining({ code: "validation" }),
    );
    expect(() => competitorStartUrl("https://")).toThrowError(
      expect.objectContaining({ code: "validation" }),
    );
  });
});

describe("competitor_semantics: кандидаты", () => {
  it("краул → n-граммы, страницы конкурента не попадают в crawl_pages", async () => {
    const memory = createMemoryStore();
    const { ctx, job } = context();
    const handler = createCompetitorSemanticsHandler(memory.store, {
      transport: mapTransport(SITE),
      resolveHost: resolvePublic,
    });

    await handler.handle(ctx);
    const report = reportOf(memory.state, job.runId);

    expect(report.pagesFetched).toBe(3);
    expect(report.htmlPages).toBe(3);
    expect(report.limit).toBe(50);
    expect(report.blockedByRobots).toBe(0);
    expect(report.errors).toBe(0);

    const montage = report.candidates.find((row) => row.lemmaKey === "монтаж окон");
    expect(montage?.pageCount).toBe(3);
    expect(montage?.sources.h1).toBe(3);

    const windows = report.candidates.find((row) => row.lemmaKey === "пластиков окн");
    expect(windows?.pageCount).toBe(2);
    expect(windows?.phrase).toBe("пластиковые окна");
    expect(windows?.sources.title).toBe(2);
    expect(windows?.sources.anchor).toBe(1);

    // Страницы конкурента — не наш краул: crawl_pages/находки не пишутся.
    expect(memory.state.pages.size).toBe(0);
    expect(memory.state.links).toHaveLength(0);
    expect(memory.state.findings).toHaveLength(0);
    // Набор фраз не сохраняется без флага.
    expect(report.savedSetId).toBeNull();
    expect(memory.state.keywordSets).toHaveLength(0);
  });

  it("частоты берутся из кэша Wordstat, отсутствие — null с пометкой", async () => {
    const memory = createMemoryStore();
    memory.state.wordstatFrequencies = [frequencyRow("пластиковые окна", 1200)];
    const { ctx, job } = context();
    const handler = createCompetitorSemanticsHandler(memory.store, {
      transport: mapTransport(SITE),
      resolveHost: resolvePublic,
    });

    await handler.handle(ctx);
    const report = reportOf(memory.state, job.runId);

    const windows = report.candidates.find((row) => row.lemmaKey === "пластиков окн");
    expect(windows?.frequency).toBe(1200);
    const montage = report.candidates.find((row) => row.lemmaKey === "монтаж окон");
    expect(montage?.frequency).toBeNull();
    expect(report.notes.join(" ")).toContain("частоты — только из глобального кэша");
  });

  it("saveAsSet пишет набор фраз источником competitor", async () => {
    const memory = createMemoryStore();
    const { ctx, job } = context({ saveAsSet: true });
    const handler = createCompetitorSemanticsHandler(memory.store, {
      transport: mapTransport(SITE),
      resolveHost: resolvePublic,
    });

    await handler.handle(ctx);
    const report = reportOf(memory.state, job.runId);

    expect(report.savedSetId).not.toBeNull();
    expect(memory.state.keywordSets).toHaveLength(1);
    const set = memory.state.keywordSets[0];
    expect(set?.source).toBe("competitor");
    expect(set?.projectId).toBe(PROJECT);
    expect(set?.phrases).toHaveLength(report.candidates.length);
    expect(set?.phrases).toContain("пластиковые окна");
    expect(set?.name).toContain("comp.test");
  });

  it("минус-слова убирают кандидатов, счётчик отброшенных честный", async () => {
    const memory = createMemoryStore();
    const { ctx, job } = context({ minusWords: ["монтаж"] });
    const handler = createCompetitorSemanticsHandler(memory.store, {
      transport: mapTransport(SITE),
      resolveHost: resolvePublic,
    });

    await handler.handle(ctx);
    const report = reportOf(memory.state, job.runId);

    expect(report.candidates.some((row) => row.lemmaKey.includes("монтаж"))).toBe(false);
    expect(report.filteredOut).toBeGreaterThan(0);
    expect(report.notes.join(" ")).toContain("минус-слова: монтаж");
  });

  it("лимит страниц зажимается в 50..500", async () => {
    const memory = createMemoryStore();
    const { ctx, job } = context({ limit: 10 });
    const handler = createCompetitorSemanticsHandler(memory.store, {
      transport: mapTransport(SITE),
      resolveHost: resolvePublic,
    });

    await handler.handle(ctx);
    expect(reportOf(memory.state, job.runId).limit).toBe(
      COMPETITOR_SEMANTICS_LIMITS.minPages,
    );
  });

  it("связанные запросы честно unavailable", async () => {
    const memory = createMemoryStore();
    const { ctx, job } = context();
    const handler = createCompetitorSemanticsHandler(memory.store, {
      transport: mapTransport(SITE),
      resolveHost: resolvePublic,
    });

    await handler.handle(ctx);
    const report = reportOf(memory.state, job.runId);
    expect(report.related).toMatchObject({ status: "unavailable", queries: [] });
    expect(report.related.reason).toContain("не подключён");
  });
});

describe("competitor_semantics: деградация", () => {
  it("robots.txt запрещает обход — no_rights", async () => {
    const memory = createMemoryStore();
    const { ctx } = context();
    const handler = createCompetitorSemanticsHandler(memory.store, {
      transport: mapTransport({
        "https://comp.test/robots.txt": htmlResponse("User-agent: *\nDisallow: /\n", {
          headers: { "content-type": "text/plain" },
        }),
        ...SITE,
      }),
      resolveHost: resolvePublic,
    });

    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "no_rights" });
  });

  it("ни одной HTML-страницы — source_unavailable", async () => {
    const memory = createMemoryStore();
    const { ctx } = context();
    const handler = createCompetitorSemanticsHandler(memory.store, {
      transport: mapTransport({
        "https://comp.test/": htmlResponse("plain text", {
          headers: { "content-type": "text/plain" },
        }),
      }),
      resolveHost: resolvePublic,
    });

    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "source_unavailable" });
  });

  it("браузерная lane не реализована — engine_unavailable", async () => {
    const memory = createMemoryStore();
    const { ctx } = context({}, "browser");
    const handler = createCompetitorSemanticsHandler(memory.store, {
      transport: mapTransport(SITE),
    });

    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "engine_unavailable" });
  });

  it("без projectId — validation", async () => {
    const memory = createMemoryStore();
    const { ctx } = context({ projectId: undefined });
    const handler = createCompetitorSemanticsHandler(memory.store, {
      transport: mapTransport(SITE),
    });

    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "validation" });
  });

  it("без competitorDomain — validation", async () => {
    const memory = createMemoryStore();
    const { ctx } = context({ competitorDomain: undefined });
    const handler = createCompetitorSemanticsHandler(memory.store, {
      transport: mapTransport(SITE),
    });

    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "validation" });
  });
});
