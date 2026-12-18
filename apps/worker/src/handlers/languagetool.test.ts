import { describe, expect, it } from "vitest";
import type { FetchResult } from "@seo/crawler";
import type { fetchPage } from "@seo/crawler";
import { createLanguageToolHandler, type LanguageToolReport } from "./languagetool";
import { createMemoryStore, createTestContext, seedPage } from "./test-support";

/**
 * F-T3-05: проверка орфографии и стиля через LanguageTool.
 * Страницы — мок loader, LanguageTool — мок fetch.
 */

const PAGE_HTML =
  "<html><head><title>Тест</title></head><body><p>Превет мир! Ещё прдложение для проверки орфографии здесь.</p></body></html>";

function pageOf(url: string, body: string, status = 200): FetchResult {
  return {
    url,
    finalUrl: url,
    status,
    ok: status < 400,
    depth: 0,
    headers: {},
    contentType: "text/html; charset=utf-8",
    charset: "utf-8",
    body,
    bytes: Buffer.byteLength(body, "utf8"),
    truncated: false,
    ttfbMs: 3,
    redirects: [],
  };
}

function mockLoader(pages: Record<string, string | number>): typeof fetchPage {
  return async (url) => {
    const found = pages[url];
    if (found === undefined || typeof found === "number") {
      return pageOf(url, "error", typeof found === "number" ? found : 404);
    }
    return pageOf(url, found);
  };
}

function ltResponse(matches: unknown[]): Response {
  return new Response(JSON.stringify({ matches, language: { name: "Russian", code: "ru" } }), {
    status: 200,
  });
}

const TYPO_MATCH = {
  message: "Возможная опечатка. Возможно, вы имели в виду «Привет».",
  shortMessage: "Возможная опечатка",
  offset: 0,
  length: 6,
  replacements: [{ value: "Привет" }],
  context: { text: "Превет мир" },
  rule: {
    id: "MORFOLOGIKYLEACCENT",
    category: { id: "TYPOS", name: "Возможная опечатка" },
    issueType: "misspelling",
  },
};

const STYLE_MATCH = {
  message: "Слишком длинное предложение — разбейте его.",
  shortMessage: "Длинное предложение",
  offset: 7,
  length: 4,
  replacements: [],
  context: { text: "Превет мир" },
  rule: {
    id: "LONG_SENTENCE",
    category: { id: "STYLE", name: "Стиль" },
    issueType: "style",
  },
};

describe("createLanguageToolHandler", () => {
  it("текст страниц проверяется, находки с типом проблемы попадают в manifest", async () => {
    const { store, state } = createMemoryStore();
    const loader = mockLoader({
      "https://site.test/": PAGE_HTML,
      "https://site.test/pricing": PAGE_HTML,
    });
    const fetchImpl = async () => ltResponse([TYPO_MATCH, STYLE_MATCH]);

    const { ctx, job } = createTestContext({
      kind: "languagetool_check",
      payload: { urls: ["https://site.test/", "https://site.test/pricing"], lang: "ru" },
    });
    const result = await createLanguageToolHandler(store, {
      loader,
      fetchImpl,
      maxUrls: 5,
    }).handle(ctx);

    expect(result?.completeness).toBe(1);
    const report = state.manifests.get(job.runId)?.languagetool as LanguageToolReport;
    expect(report.checked).toBe(2);
    expect(report.failed).toBe(0);
    expect(report.totalFindings).toBe(4);
    expect(report.pages[0]?.ok).toBe(true);
    expect(report.pages[0]?.findings[0]).toMatchObject({
      kind: "orthography",
      ruleId: "MORFOLOGIKYLEACCENT",
      replacements: ["Привет"],
      url: "https://site.test/",
    });
    expect(report.pages[0]?.findings[1]).toMatchObject({ kind: "style", replacements: [] });
  });

  it("длинная страница чанкуется, все части проверяются", async () => {
    const { store, state } = createMemoryStore();
    const longText = `<html><body><p>${"Предложение с текстом для проверки. ".repeat(900)}</p></body></html>`;
    const loader = mockLoader({ "https://site.test/long": longText });
    let requests = 0;
    const fetchImpl = async () => {
      requests += 1;
      return ltResponse([]);
    };

    const { ctx, job } = createTestContext({
      kind: "languagetool_check",
      payload: { urls: ["https://site.test/long"], lang: "ru", fromCrawl: false },
    });
    await createLanguageToolHandler(store, { loader, fetchImpl }).handle(ctx);

    const report = state.manifests.get(job.runId)?.languagetool as LanguageToolReport;
    expect(report.pages[0]?.ok).toBe(true);
    expect(requests).toBeGreaterThan(1);
  });

  it("ошибка загрузки страницы не роняет прогон, остальные проверяются", async () => {
    const { store, state } = createMemoryStore();
    const loader = mockLoader({ "https://site.test/": PAGE_HTML, "https://broken.test/": 500 });
    const fetchImpl = async () => ltResponse([]);

    const { ctx, job } = createTestContext({
      kind: "languagetool_check",
      payload: {
        urls: ["https://site.test/", "https://broken.test/"],
        lang: "ru",
        fromCrawl: false,
      },
    });
    const result = await createLanguageToolHandler(store, { loader, fetchImpl }).handle(ctx);

    expect(result?.completeness).toBe(1);
    const report = state.manifests.get(job.runId)?.languagetool as LanguageToolReport;
    expect(report.checked).toBe(2);
    expect(report.failed).toBe(1);
    const broken = report.pages.find((page) => page.url.includes("broken"));
    expect(broken?.ok).toBe(false);
    expect(broken?.error).toBeTruthy();
  });

  it("без URL и без краула — validation-ошибка", async () => {
    const { store } = createMemoryStore();
    const { ctx } = createTestContext({
      kind: "languagetool_check",
      payload: { urls: [], fromCrawl: true, crawlLimit: 5 },
    });
    await expect(createLanguageToolHandler(store).handle(ctx)).rejects.toMatchObject({
      code: "validation",
    });
  });

  it("страницы нет в выдаче (не-JSON/502) — ошибка попадает в отчёт", async () => {
    const { store, state } = createMemoryStore();
    // Один вызов источника падает (502), второй отвечает пусто: считаем по страницам.
    const loader = mockLoader({
      "https://site.test/a": PAGE_HTML,
      "https://site.test/b": PAGE_HTML,
    });
    let calls = 0;
    const fetchImpl = async () => {
      calls += 1;
      return calls === 1 ? new Response("boom", { status: 502 }) : ltResponse([]);
    };

    const { ctx, job } = createTestContext({
      kind: "languagetool_check",
      payload: { urls: ["https://site.test/a", "https://site.test/b"], lang: "ru", fromCrawl: false },
    });
    const result = await createLanguageToolHandler(store, { loader, fetchImpl }).handle(ctx);
    expect(result?.completeness).toBe(1);
    const report = state.manifests.get(job.runId)?.languagetool as LanguageToolReport;
    expect(report.failed).toBe(1);
    expect(report.pages.find((page) => !page.ok)?.error).toContain("502");
  });

  it("источник недоступен для всех страниц — честный source_unavailable", async () => {
    const { store } = createMemoryStore();
    const loader = mockLoader({ "https://site.test/": PAGE_HTML });
    const fetchImpl = async () => {
      throw new Error("connect timeout");
    };

    const { ctx } = createTestContext({
      kind: "languagetool_check",
      payload: { urls: ["https://site.test/"], lang: "ru", fromCrawl: false },
    });
    await expect(createLanguageToolHandler(store, { loader, fetchImpl }).handle(ctx)).rejects.toMatchObject({
      code: "source_unavailable",
    });
  });

  it("self-hosted baseUrl из env уходит в запрос", async () => {
    const { store } = createMemoryStore();
    const loader = mockLoader({ "https://site.test/": PAGE_HTML });
    let seenUrl = "";
    const fetchImpl = async (url: string) => {
      seenUrl = String(url);
      return ltResponse([]);
    };

    const { ctx } = createTestContext({
      kind: "languagetool_check",
      payload: { urls: ["https://site.test/"], lang: "ru", fromCrawl: false },
      env: { LANGUAGETOOL_BASE_URL: "http://127.0.0.1:8010/v2" },
    });
    await createLanguageToolHandler(store, { loader, fetchImpl }).handle(ctx);
    expect(seenUrl).toBe("http://127.0.0.1:8010/v2/check");
  });

  it("страницы берутся из краула, если urls не задан", async () => {
    const { store, state } = createMemoryStore();
    seedPage(state, { url: "https://site.test/from-crawl", finalUrl: "https://site.test/from-crawl" });
    const loader = mockLoader({ "https://site.test/from-crawl": PAGE_HTML });
    const fetchImpl = async () => ltResponse([TYPO_MATCH]);

    const { ctx, job } = createTestContext({
      kind: "languagetool_check",
      payload: { fromCrawl: true, crawlLimit: 5 },
    });
    await createLanguageToolHandler(store, { loader, fetchImpl }).handle(ctx);
    const report = state.manifests.get(job.runId)?.languagetool as LanguageToolReport;
    expect(report.checked).toBe(1);
    expect(report.pages[0]?.url).toBe("https://site.test/from-crawl");
  });
});
