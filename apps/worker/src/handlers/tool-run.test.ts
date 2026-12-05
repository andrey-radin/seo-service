import { describe, expect, it } from "vitest";
import type { fetchPage } from "@seo/crawler";
import { createMemoryStore, createTestContext, seedPage } from "./test-support";
import { createToolRunHandler, diffSitemapWithCrawl, sitemapLocs } from "./tool-run";

type Loader = typeof fetchPage;

function loaderFor(pages: Record<string, string>): Loader {
  return (async (url: string) => {
    const body = pages[url];
    if (body === undefined) {
      return {
        url,
        finalUrl: url,
        status: 404,
        ok: false,
        depth: 0,
        headers: { "content-type": "text/plain" },
        contentType: "text/plain",
        charset: "utf-8",
        body: "not found",
        bytes: 9,
        truncated: false,
        ttfbMs: 1,
        redirects: [],
      };
    }
    return {
      url,
      finalUrl: url,
      status: 200,
      ok: true,
      depth: 0,
      headers: {},
      contentType: "application/xml",
      charset: "utf-8",
      body,
      bytes: Buffer.byteLength(body),
      truncated: false,
      ttfbMs: 1,
      redirects: [],
    };
  }) as Loader;
}

describe("sitemap helpers", () => {
  it("извлекает <loc> и раскрывает HTML-сущности", () => {
    const xml = `<urlset><url><loc>https://site.test/a?x=1&amp;y=2</loc></url></urlset>`;
    expect(sitemapLocs(xml)).toEqual(["https://site.test/a?x=1&y=2"]);
  });

  it("считает пересечение с краулом по нормализованному URL", () => {
    const diff = diffSitemapWithCrawl(
      ["https://site.test/a/", "https://site.test/b"],
      ["https://site.test/a", "https://site.test/c"],
    );
    expect(diff).toEqual({ inBoth: 1, onlyInSitemap: 1, onlyInCrawl: 1 });
  });
});

describe("createToolRunHandler (seo_tags)", () => {
  function tagsLoader(pages: Record<string, string>): Loader {
    return (async (url: string) => {
      const body = pages[url];
      if (body === undefined) throw new Error(`ECONNREFUSED ${url}`);
      return {
        url,
        finalUrl: url,
        status: 200,
        ok: true,
        depth: 0,
        headers: { "content-type": "text/html" },
        contentType: "text/html",
        charset: "utf-8",
        body,
        bytes: Buffer.byteLength(body),
        truncated: false,
        ttfbMs: 1,
        redirects: [],
      };
    }) as Loader;
  }

  const page = (title: string) =>
    `<html><head><title>${title}</title></head><body><h1>${title}</h1></body></html>`;

  it("пишет таблицу в manifest.seoTags и findings по правилам", async () => {
    const { store, state } = createMemoryStore();
    const { ctx, job } = createTestContext({
      kind: "tool_run",
      payload: {
        toolId: "seo_tags",
        urls: ["https://site.test/", "https://site.test/a"],
        generate: true,
        template: "{title} — купить",
      },
    });

    const handler = createToolRunHandler(store, {
      fetchPageImpl: tagsLoader({
        "https://site.test/": page("Главная"),
        "https://site.test/a": page("Главная"),
      }),
    });
    const result = await handler.handle(ctx);
    expect(result?.completeness).toBe(1);

    const report = state.manifests.get(job.runId)?.seoTags as Record<string, unknown>;
    expect(report.urlCount).toBe(2);
    expect(report.checked).toBe(2);
    expect((report.rows as unknown[]).length).toBe(2);
    const duplicates = report.duplicates as { titles: Array<{ count: number }> };
    expect(duplicates.titles[0]?.count).toBe(2);
    const generation = report.generation as { rows: Array<{ title: string }> };
    expect(generation.rows[0]?.title).toBe("Главная — купить");

    // Правила §17.22 отработали по каждой странице: findings попали в стор.
    expect(state.findings.length).toBeGreaterThan(0);
    expect(new Set(state.findings.map((finding) => finding.ruleId)).has("description_missing")).toBe(
      true,
    );
  });

  it("без payload.urls падает validation", async () => {
    const { store } = createMemoryStore();
    const { ctx } = createTestContext({ kind: "tool_run", payload: { toolId: "seo_tags" } });
    const handler = createToolRunHandler(store, { fetchPageImpl: tagsLoader({}) });
    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "validation" });
  });

  it("browser lane честно engine_unavailable (рендер JS не реализован)", async () => {
    const { store } = createMemoryStore();
    const { ctx } = createTestContext({
      kind: "tool_run",
      lane: "browser",
      payload: { toolId: "seo_tags", urls: ["https://site.test/"] },
    });
    const handler = createToolRunHandler(store, { fetchPageImpl: tagsLoader({}) });
    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "engine_unavailable" });
  });

  it("берёт URL из manifest.<step> (urlsFromStep), снимает дубли, сохраняет порядок", async () => {
    const { store, state } = createMemoryStore();
    const { ctx, job } = createTestContext({
      kind: "tool_run",
      manifest: {
        serp: [
          {
            query: "seo агентство",
            organic: [
              { position: 1, url: "https://site.test/" },
              { position: 2, url: "https://site.test/a" },
              { position: 3, url: "https://SITE.test/a/" },
            ],
          },
          {
            query: "продвижение",
            organic: [{ position: 1, url: "https://site.test/b" }],
          },
        ],
      },
      payload: { toolId: "seo_tags", urlsFromStep: "serp" },
    });

    const handler = createToolRunHandler(store, {
      fetchPageImpl: tagsLoader({
        "https://site.test/": page("Главная"),
        "https://site.test/a": page("Страница"),
        "https://site.test/b": page("Блог"),
      }),
    });
    const result = await handler.handle(ctx);
    expect(result?.completeness).toBe(1);

    const report = state.manifests.get(job.runId)?.seoTags as {
      urlCount: number;
      rows: Array<{ url: string }>;
    };
    // Дубль «https://SITE.test/a/» снят по urlDedupKey, порядок выдачи сохранён.
    expect(report.urlCount).toBe(3);
    expect(report.rows.map((row) => row.url)).toEqual([
      "https://site.test/",
      "https://site.test/a",
      "https://site.test/b",
    ]);
  });

  it("пустая выдача SERP — completeness 0 и пометка, а не ошибка", async () => {
    const { store, state } = createMemoryStore();
    const { ctx, job } = createTestContext({
      kind: "tool_run",
      manifest: { serp: [{ query: "нет выдачи", organic: [] }] },
      payload: { toolId: "seo_tags", urlsFromStep: "serp" },
    });

    const handler = createToolRunHandler(store, { fetchPageImpl: tagsLoader({}) });
    const result = await handler.handle(ctx);
    expect(result?.completeness).toBe(0);

    const report = state.manifests.get(job.runId)?.seoTags as {
      urlCount: number;
      rows: unknown[];
      notes: string[];
    };
    expect(report.urlCount).toBe(0);
    expect(report.rows).toEqual([]);
    expect(report.notes.join(" ")).toMatch(/не дал URL/);
    expect(state.findings).toHaveLength(0);
  });
});

describe("createToolRunHandler (ai_bot_access)", () => {
  it("пишет отчёт в manifest.aiBotAccess, беря ботов из справочника БД", async () => {
    const { store, state } = createMemoryStore({
      dictionaries: new Map([
        ["ai_bots", ["GPTBot", "ClaudeBot"]],
      ]),
    });
    seedPage(state, { url: "https://site.test/" });

    const { ctx, job } = createTestContext({
      kind: "tool_run",
      payload: { toolId: "ai_bot_access", url: "https://site.test/", checkLlmsTxt: true },
    });

    const loader = loaderFor({
      "https://site.test/robots.txt": ["User-agent: GPTBot", "Disallow: /"].join("\n"),
      "https://site.test/llms.txt": "# Site\n> Сводка.\n- [Главная](https://site.test/)\n",
    });

    const handler = createToolRunHandler(store, { fetchPageImpl: loader });
    const result = await handler.handle(ctx);
    expect(result?.completeness).toBe(1);

    const report = state.manifests.get(job.runId)?.aiBotAccess as Record<string, unknown>;
    expect(report.origin).toBe("https://site.test");
    expect(report.robotsFound).toBe(true);
    expect(report.bots).toHaveLength(2);
    expect(report.blockedCount).toBe(1);
    expect(report.llmsTxt).toMatchObject({ found: true, valid: true });
    expect(report.llmsTxtCoverage).toEqual({ crawlUrls: 1, listed: 1, missing: 0 });
  });

  it("резолвит домен из projectId, если payload.url не задан", async () => {
    const projectId = "11111111-1111-4111-8111-111111111111";
    const { store, state } = createMemoryStore();
    state.projectDomains.set(projectId, "site.test");
    seedPage(state, { url: "https://site.test/" });
    const { ctx, job } = createTestContext({
      kind: "tool_run",
      payload: { toolId: "ai_bot_access", projectId, checkLlmsTxt: false },
    });
    const handler = createToolRunHandler(store, {
      fetchPageImpl: loaderFor({ "https://site.test/robots.txt": "User-agent: *\nAllow: /\n" }),
    });

    await handler.handle(ctx);

    const report = state.manifests.get(job.runId)?.aiBotAccess as Record<string, unknown>;
    expect(report.origin).toBe("https://site.test");
  });

  it("без справочника в БД использует AI_BOTS_SEED (21 бот)", async () => {
    const { store, state } = createMemoryStore();
    seedPage(state, { url: "https://site.test/" });

    const { ctx, job } = createTestContext({
      kind: "tool_run",
      payload: { toolId: "ai_bot_access", url: "https://site.test/" },
    });

    const handler = createToolRunHandler(store, {
      fetchPageImpl: loaderFor({ "https://site.test/robots.txt": "User-agent: *\nAllow: /\n" }),
    });
    await handler.handle(ctx);

    const report = state.manifests.get(job.runId)?.aiBotAccess as Record<string, unknown>;
    expect(report.bots).toHaveLength(21);
    expect(report.unknownCount).toBe(0);
  });

  it("без payload.url падает validation", async () => {
    const { store } = createMemoryStore();
    const { ctx } = createTestContext({ kind: "tool_run", payload: { toolId: "ai_bot_access" } });
    const handler = createToolRunHandler(store, { fetchPageImpl: loaderFor({}) });
    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "validation" });
  });
});

describe("createToolRunHandler (sitemap_audit)", () => {
  it("читает robots+sitemap, сверяет с crawl_pages и пишет manifest", async () => {
    const { store, state } = createMemoryStore();
    seedPage(state, { url: "https://site.test/" });
    seedPage(state, { url: "https://site.test/about" });

    const { ctx, job } = createTestContext({
      kind: "tool_run",
      payload: { toolId: "sitemap_audit", compareWithCrawl: true },
    });

    const loader = loaderFor({
      "https://site.test/robots.txt": "User-agent: *\nSitemap: https://site.test/sitemap.xml\n",
      "https://site.test/sitemap.xml":
        `<urlset><url><loc>https://site.test/</loc></url>` +
        `<url><loc>https://site.test/about</loc></url>` +
        `<url><loc>https://site.test/old</loc></url></urlset>`,
    });

    const handler = createToolRunHandler(store, { fetchPageImpl: loader });
    const result = await handler.handle(ctx);
    expect(result?.completeness).toBe(1);

    const manifest = state.manifests.get(job.runId);
    const sitemap = manifest?.sitemap as Record<string, unknown>;
    expect(sitemap.origin).toBe("https://site.test");
    expect(sitemap.found).toBe(true);
    expect(sitemap.urlCount).toBe(3);
    expect(sitemap.crawledCount).toBe(2);
    expect(sitemap.inBoth).toBe(2);
    expect(sitemap.onlyInSitemap).toBe(1);
    expect(sitemap.onlyInCrawl).toBe(0);
  });

  it("раскрывает sitemapindex на дочерние карты", async () => {
    const { store, state } = createMemoryStore();
    seedPage(state, { url: "https://site.test/" });

    const { ctx, job } = createTestContext({
      kind: "tool_run",
      payload: { toolId: "sitemap_audit" },
    });

    const loader = loaderFor({
      "https://site.test/sitemap.xml":
        `<sitemapindex><sitemap><loc>https://site.test/sitemap-1.xml</loc></sitemap></sitemapindex>`,
      "https://site.test/sitemap-1.xml": `<urlset><url><loc>https://site.test/</loc></url></urlset>`,
    });

    const handler = createToolRunHandler(store, { fetchPageImpl: loader });
    await handler.handle(ctx);

    const sitemap = state.manifests.get(job.runId)?.sitemap as Record<string, unknown>;
    expect(sitemap.urlCount).toBe(1);
    expect(sitemap.sitemaps).toEqual([
      "https://site.test/sitemap.xml",
      "https://site.test/sitemap-1.xml",
    ]);
  });

  it("без краула sitemap_audit не запускается", async () => {
    const { store } = createMemoryStore();
    const { ctx } = createTestContext({ kind: "tool_run", payload: { toolId: "sitemap_audit" } });
    const handler = createToolRunHandler(store, { fetchPageImpl: loaderFor({}) });
    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "validation" });
  });

  it("неизвестный toolId отвергается", async () => {
    const { store } = createMemoryStore();
    const { ctx } = createTestContext({ kind: "tool_run", payload: { toolId: "wordstat" } });
    const handler = createToolRunHandler(store, { fetchPageImpl: loaderFor({}) });
    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "validation" });
  });
});

describe("createToolRunHandler (html_editor)", () => {
  it("чистит HTML по whitelist и пишет manifest.htmlEditor без сети", async () => {
    const { store, state } = createMemoryStore();
    const { ctx, job } = createTestContext({
      kind: "tool_run",
      payload: {
        toolId: "html_editor",
        projectId: "72914112-a36c-4110-b855-bc16c1cc0239",
        url: "https://site.test/page",
        html: '<p onclick="x()">Текст<script>alert(1)</script></p><a href="javascript:1">x</a>',
      },
    });

    const handler = createToolRunHandler(store, { fetchPageImpl: loaderFor({}) });
    const result = await handler.handle(ctx);
    expect(result?.completeness).toBe(1);

    const report = state.manifests.get(job.runId)?.htmlEditor as Record<string, unknown>;
    expect(report.mode).toBe("html");
    expect(report.changed).toBe(true);
    expect(report.html).toBe("<p>Текст</p><a>x</a>");
    expect(report.blockedUrls).toEqual(["javascript:1"]);
    expect(report.removedTags).toEqual([{ name: "script", count: 1 }]);
    expect(report.removedAttributes).toEqual([
      { name: "href", count: 1 },
      { name: "onclick", count: 1 },
    ]);
    expect(report.url).toBe("https://site.test/page");
    expect(report.textChars).toBe("Текст x".length);
  });

  it("режим текста: экранирует разметку и делит на абзацы", async () => {
    const { store, state } = createMemoryStore();
    const { ctx, job } = createTestContext({
      kind: "tool_run",
      payload: { toolId: "html_editor", text: "первый <b>\n\nвторой" },
    });

    await createToolRunHandler(store, { fetchPageImpl: loaderFor({}) }).handle(ctx);

    const report = state.manifests.get(job.runId)?.htmlEditor as Record<string, unknown>;
    expect(report.mode).toBe("text");
    expect(report.html).toBe("<p>первый &lt;b&gt;</p><p>второй</p>");
    expect(report.notes).toContain(
      "вход — текст: разметка экранирована, пустая строка стала абзацем",
    );
  });

  it("чистый HTML не помечается как изменённый", async () => {
    const { store, state } = createMemoryStore();
    const { ctx, job } = createTestContext({
      kind: "tool_run",
      payload: { toolId: "html_editor", html: "<p>уже чисто</p>" },
    });

    await createToolRunHandler(store, { fetchPageImpl: loaderFor({}) }).handle(ctx);

    const report = state.manifests.get(job.runId)?.htmlEditor as Record<string, unknown>;
    expect(report.changed).toBe(false);
    expect(report.notes).toContain("разметка уже соответствовала whitelist — изменений нет");
  });

  it("html+text одновременно, пустой вход и битый URL — validation", async () => {
    const { store } = createMemoryStore();
    const handler = createToolRunHandler(store, { fetchPageImpl: loaderFor({}) });

    for (const payload of [
      { toolId: "html_editor", html: "<p>a</p>", text: "a" },
      { toolId: "html_editor" },
      { toolId: "html_editor", html: "<p>a</p>", url: "ftp://site.test/" },
    ]) {
      const { ctx } = createTestContext({ kind: "tool_run", payload });
      await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "validation" });
    }
  });
});
