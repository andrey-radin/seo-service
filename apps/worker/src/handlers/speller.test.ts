import { describe, expect, it } from "vitest";
import type { FetchResult } from "@seo/crawler";
import type { fetchPage } from "@seo/crawler";
import { createSpellerHandler, type SpellerReport } from "./speller";
import { createMemoryStore, createTestContext } from "./test-support";

/**
 * F-T2-24: проверка орфографии через Яндекс.Спеллер.
 * Страницы — мок loader, Спеллер — мок fetch.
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

function spellerResponseXml(pairs: Array<[string, string]>): string {
  let pos = 0;
  const errors = pairs
    .map(([word, suggestion]) => {
      const xml =
        `<error><code>1</code><pos>${pos}</pos><len>${word.length}</len>` +
        `<word>${word}</word><c>${suggestion}</c></error>`;
      pos += word.length + 1;
      return xml;
    })
    .join("");
  return `<?xml version="1.0"?><SpellResult>${errors}</SpellResult>`;
}

describe("createSpellerHandler", () => {
  it("текст страниц проверяется, находки попадают в manifest", async () => {
    const { store, state } = createMemoryStore();
    const loader = mockLoader({
      "https://site.test/": PAGE_HTML,
      "https://site.test/pricing": PAGE_HTML,
    });
    const spellerFetch = async () =>
      new Response(spellerResponseXml([["Превет", "Привет"], ["Превета", "Привета"]]), { status: 200 });

    const { ctx, job } = createTestContext({
      kind: "speller_check",
      payload: { urls: ["https://site.test/", "https://site.test/pricing"], lang: "ru" },
    });
    const result = await createSpellerHandler(store, {
      loader,
      spellerFetch,
      maxUrls: 5,
    }).handle(ctx);

    expect(result?.completeness).toBe(1);
    const report = state.manifests.get(job.runId)?.speller as SpellerReport;
    expect(report.checked).toBe(2);
    expect(report.failed).toBe(0);
    expect(report.totalFindings).toBe(4);
    expect(report.pages[0]?.ok).toBe(true);
    expect(report.pages[0]?.findings[0]?.word).toBe("Превет");
    expect(report.pages[0]?.findings[0]?.suggestions[0]).toBe("Привет");
  });

  it("ошибка загрузки страницы не роняет прогон, остальные проверяются", async () => {
    const { store, state } = createMemoryStore();
    const loader = mockLoader({ "https://site.test/": PAGE_HTML, "https://broken.test/": 500 });
    const spellerFetch = async () => new Response("<SpellResult></SpellResult>", { status: 200 });

    const { ctx, job } = createTestContext({
      kind: "speller_check",
      payload: {
        urls: ["https://site.test/", "https://broken.test/"],
        lang: "ru",
        fromCrawl: false,
      },
    });
    const result = await createSpellerHandler(store, { loader, spellerFetch }).handle(ctx);

    expect(result?.completeness).toBe(1);
    const report = state.manifests.get(job.runId)?.speller as SpellerReport;
    expect(report.checked).toBe(2);
    expect(report.failed).toBe(1);
    const broken = report.pages.find((page) => page.url.includes("broken"));
    expect(broken?.ok).toBe(false);
    expect(broken?.error).toBeTruthy();
  });

  it("без URL и без краула — validation-ошибка", async () => {
    const { store } = createMemoryStore();
    const { ctx } = createTestContext({
      kind: "speller_check",
      payload: { urls: [], fromCrawl: true, crawlLimit: 5 },
    });
    await expect(createSpellerHandler(store).handle(ctx)).rejects.toMatchObject({
      code: "validation",
    });
  });

  it("ошибка Спеллера по странице попадает в отчёт", async () => {
    const { store, state } = createMemoryStore();
    const loader = mockLoader({ "https://site.test/": PAGE_HTML });
    const spellerFetch = async () => new Response("boom", { status: 502 });

    const { ctx, job } = createTestContext({
      kind: "speller_check",
      payload: { urls: ["https://site.test/"], lang: "ru", fromCrawl: false },
    });
    await createSpellerHandler(store, { loader, spellerFetch }).handle(ctx);
    const report = state.manifests.get(job.runId)?.speller as SpellerReport;
    expect(report.failed).toBe(1);
    expect(report.pages[0]?.error).toContain("502");
  });
});
