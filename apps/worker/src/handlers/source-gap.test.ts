import { describe, expect, it } from "vitest";
import type { AiCheckRow } from "@seo/db";
import {
  buildSourceGap,
  buildSourceGapCsv,
  siteKeyOf,
  totalMentions,
} from "./source-gap";

const NOW = new Date("2026-12-17T10:00:00Z");

function check(overrides: Partial<AiCheckRow> = {}): AiCheckRow {
  return {
    id: "check-1",
    promptId: "prompt-1",
    promptText: "где купить окна",
    intentName: null,
    runId: null,
    repeat: null,
    engine: "chatgpt",
    region: null,
    checkedAt: NOW,
    answerRef: null,
    screenshotRef: null,
    answerText: null,
    sources: [],
    brandMentions: {},
    competitorMentions: {},
    siteCited: false,
    siteSourcePosition: null,
    citationQuality: "unknown",
    sentiment: null,
    sentimentScore: null,
    sentimentAspects: {},
    status: "ok",
    sessionId: null,
    ...overrides,
  };
}

function source(domain: string, url = `https://${domain}/page`) {
  return { domain, url, position: 1 };
}

describe("siteKeyOf / totalMentions", () => {
  it("нормализует домены и считает упоминания разных форм", () => {
    expect(siteKeyOf("https://www.habr.com/a")).toBe("habr.com");
    expect(siteKeyOf("blog.example.ru")).toBe("example.ru");
    expect(siteKeyOf("")).toBeNull();
    expect(siteKeyOf("не домен")).toBeNull();
    expect(totalMentions({ A: 2, B: [1, 2], C: { count: 3 }, D: true, E: null })).toBe(8);
  });
});

describe("buildSourceGap", () => {
  it("считает пробелы только там, где нас нет, и исключает свои домены", () => {
    const report = buildSourceGap("project-1", [
      check({
        id: "c1",
        sources: [source("habr.com"), source("site.test"), source("vc.ru", "https://vc.ru/x")],
        competitorMentions: { "rival.test": 1 },
      }),
      check({
        id: "c2",
        promptId: "prompt-2",
        sources: [source("habr.com"), source("site.test")],
        brandMentions: { Site: 1 },
      }),
      check({
        id: "c3",
        engine: "yandex",
        promptId: "prompt-3",
        sources: [source("vc.ru"), source("habr.com")],
        siteCited: true,
      }),
    ], {
      periodDays: 30,
      projectDomain: "site.test",
      ourDomains: ["www.site.test"],
      competitorDomains: ["rival.test"],
      minAppearances: 1,
      now: () => NOW,
    });

    expect(report.checks).toEqual({ total: 3, withoutUs: 1 });
    expect(report.periodDays).toBe(30);
    expect(report.sourcesSeen).toBe(2);
    expect(report.gapDomains.map((row) => row.domain)).toEqual(["habr.com", "vc.ru"]);
    const habr = report.gapDomains[0]!;
    expect(habr).toMatchObject({ missedChecks: 1, appearances: 3, prompts: 1 });
    expect(habr.engines).toEqual(["chatgpt"]);
    expect(habr.examplePrompts).toEqual(["где купить окна"]);
    expect(habr.exampleUrls).toEqual(["https://habr.com/page"]);
    // В c1 рядом упомянут конкурент; в c3 нас цитировали.
    expect(habr.withCompetitor).toBe(1);
  });

  it("фильтрует по minAppearances, сортирует и ограничивает", () => {
    const checks = [
      check({ id: "c1", sources: [source("a.test"), source("b.test"), source("c.test")] }),
      check({ id: "c2", sources: [source("a.test"), source("b.test")] }),
      check({ id: "c3", sources: [source("a.test")] }),
    ];
    const report = buildSourceGap("project-1", checks, {
      projectDomain: null,
      minAppearances: 2,
      limit: 2,
      now: () => NOW,
    });
    expect(report.gapDomains.map((row) => row.domain)).toEqual(["a.test", "b.test"]);
    expect(report.gapDomains[0]?.missedChecks).toBe(3);
    expect(report.gapDomains[1]?.missedChecks).toBe(2);
  });

  it("дубли одного домена в проверке не задваивают счётчики", () => {
    const report = buildSourceGap("project-1", [
      check({ id: "c1", sources: [source("habr.com"), source("habr.com", "https://habr.com/other")] }),
    ], { projectDomain: null, minAppearances: 1, now: () => NOW });
    expect(report.gapDomains[0]).toMatchObject({ domain: "habr.com", appearances: 1, missedChecks: 1 });
    expect(report.gapDomains[0]?.exampleUrls).toEqual(["https://habr.com/page"]);
  });

  it("пустая база честно даёт ноль с заметкой", () => {
    const report = buildSourceGap("project-1", [], { projectDomain: "site.test", now: () => NOW });
    expect(report.checks).toEqual({ total: 0, withoutUs: 0 });
    expect(report.gapDomains).toEqual([]);
    expect(report.notes.join(" ")).toContain("успешных нейро-проверок за период нет");
  });

  it("CSV экранирует запятые и кавычки", () => {
    const csv = buildSourceGapCsv({
      checkedAt: NOW.toISOString(),
      projectId: "p",
      periodDays: 7,
      engines: ["chatgpt"],
      checks: { total: 1, withoutUs: 1 },
      sourcesSeen: 1,
      gapDomains: [{
        domain: "habr.com",
        missedChecks: 1,
        appearances: 1,
        prompts: 1,
        engines: ["chatgpt"],
        withCompetitor: 0,
        exampleUrls: ["https://habr.com/a,b"],
        examplePrompts: [],
      }],
      notes: [],
    });
    expect(csv.split("\n")[0]).toBe("domain,missed_checks,appearances,prompts,engines,with_competitor,example_urls");
    expect(csv).toContain('"https://habr.com/a,b"');
  });
});
