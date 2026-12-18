import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { fetchPage } from "@seo/crawler";
import { createMemoryStore, createTestContext, fullPage, mapTransport, resolvePublic, seedPage } from "./test-support";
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

  it("browser lane без renderJs честно engine_unavailable", async () => {
    const { store } = createMemoryStore();
    const { ctx } = createTestContext({
      kind: "tool_run",
      lane: "browser",
      payload: { toolId: "seo_tags", urls: ["https://site.test/"] },
    });
    const handler = createToolRunHandler(store, { fetchPageImpl: tagsLoader({}) });
    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "engine_unavailable" });
  });

  it("renderJs=true: seo_tags читает страницы через рендер-транспорт", async () => {
    const { store, state } = createMemoryStore();
    const { ctx, job } = createTestContext({
      kind: "tool_run",
      lane: "browser",
      payload: { toolId: "seo_tags", urls: ["https://site.test/"], renderJs: true },
    });
    let closed = false;
    const transport = Object.assign(
      mapTransport({ "https://site.test/": fullPage("Рендер тегов") }),
      { close: async () => { closed = true; } },
    );
    const handler = createToolRunHandler(store, {
      renderTransportFactory: async () => transport,
      resolveHost: resolvePublic,
    });
    const result = await handler.handle(ctx);
    expect(result?.completeness).toBe(1);
    const report = state.manifests.get(job.runId)?.seoTags as { checked: number; rows: Array<{ title: string | null }> };
    expect(report.checked).toBe(1);
    expect(report.rows[0]?.title).toBe("Рендер тегов");
    expect(closed).toBe(true);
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

describe("createToolRunHandler (source_gap)", () => {
  const TEMP: string[] = [];
  afterEach(() => {
    for (const dir of TEMP.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  function tempDir(): string {
    const dir = mkdtempSync(join("C:/Temp/opencode", "source-gap-"));
    TEMP.push(dir);
    return dir;
  }

  function seedNeuro(
    state: ReturnType<typeof createMemoryStore>["state"],
    projectId: string,
    checks: Array<{
      promptId: string;
      engine: string;
      domain: string;
      url: string;
      siteCited?: boolean;
      brandMentions?: Record<string, unknown>;
      competitorMentions?: Record<string, unknown>;
    }>,
  ): void {
    const setId = randomUUID();
    state.neuroPromptSets.push({
      id: setId,
      projectId,
      name: "Основной",
      brand: "Site",
      domain: "site.test",
      competitors: ["rival.test"],
      region: null,
      language: "ru",
    });
    const promptIds = new Set<string>();
    for (const entry of checks) {
      if (!promptIds.has(entry.promptId)) {
        promptIds.add(entry.promptId);
        state.neuroPrompts.push({
          id: entry.promptId,
          setId,
          text: `промпт ${entry.promptId}`,
          intentName: null,
          variations: [],
          intentTag: null,
          priority: 0,
          status: "active",
        });
      }
      state.aiChecks.push({
        id: randomUUID(),
        promptId: entry.promptId,
        engine: entry.engine,
        region: null,
        checkedAt: new Date(),
        answerRef: null,
        screenshotRef: null,
        answerText: null,
        sources: [{ url: entry.url, domain: entry.domain, position: 1 }],
        brandMentions: entry.brandMentions ?? {},
        competitorMentions: entry.competitorMentions ?? {},
        fanoutQueries: [],
        siteCited: entry.siteCited ?? false,
        siteSourcePosition: null,
        status: "ok",
        sessionId: null,
      });
    }
  }

  it("строит пробелы по ai_checks, пишет CSV-отчёт и manifest.sourceGap", async () => {
    const { store, state } = createMemoryStore();
    const projectId = randomUUID();
    state.projectDomains.set(projectId, "site.test");
    seedNeuro(state, projectId, [
      { promptId: "p1", engine: "chatgpt", domain: "habr.com", url: "https://habr.com/a", competitorMentions: { "rival.test": 1 } },
      { promptId: "p1", engine: "chatgpt", domain: "habr.com", url: "https://habr.com/b", brandMentions: { Site: 1 } },
      { promptId: "p2", engine: "yandex", domain: "site.test", url: "https://site.test/" },
    ]);
    const reportsDir = tempDir();
    const { ctx, job } = createTestContext({
      kind: "tool_run",
      payload: { toolId: "source_gap", projectId, minAppearances: 1, createActions: true },
      reportsDir,
    });

    const result = await createToolRunHandler(store).handle(ctx);
    expect(result?.completeness).toBe(1);

    const report = state.manifests.get(job.runId)?.sourceGap as {
      checks: { total: number; withoutUs: number };
      gapDomains: Array<{ domain: string; missedChecks: number; appearances: number; withCompetitor: number }>;
      csvPath: string;
      createdActions: number;
    };
    expect(report.checks).toEqual({ total: 3, withoutUs: 2 });
    expect(report.gapDomains).toEqual([
      expect.objectContaining({ domain: "habr.com", missedChecks: 1, appearances: 2, withCompetitor: 1 }),
    ]);
    // Пробел превращается в задачу плана работ с детерминированным ключом.
    expect(report.createdActions).toBe(1);
    const action = [...state.todoTasks.values()].find((task) => task.taskKey === "source_gap:habr.com");
    expect(action).toMatchObject({ status: "open", scope: "site", sourceKind: "source_gap" });
    expect(existsSync(report.csvPath)).toBe(true);
    expect(readFileSync(report.csvPath, "utf8").split("\n")[0]).toContain("domain,missed_checks");
    expect(state.reports.at(-1)).toMatchObject({ template: "source_gap", format: "csv" });
  });

  it("без успешных проверок — полнота 0 и честная заметка", async () => {
    const { store, state } = createMemoryStore();
    const projectId = randomUUID();
    state.projectDomains.set(projectId, "site.test");
    const { ctx, job } = createTestContext({
      kind: "tool_run",
      payload: { toolId: "source_gap", projectId },
      reportsDir: tempDir(),
    });

    const result = await createToolRunHandler(store).handle(ctx);
    expect(result?.completeness).toBe(0);
    const report = state.manifests.get(job.runId)?.sourceGap as { notes: string[]; gapDomains: unknown[] };
    expect(report.gapDomains).toEqual([]);
    expect(report.notes.join(" ")).toContain("успешных нейро-проверок за период нет");
  });

  it("без projectId — validation", async () => {
    const { store } = createMemoryStore();
    const { ctx } = createTestContext({ kind: "tool_run", payload: { toolId: "source_gap" } });
    await expect(createToolRunHandler(store).handle(ctx)).rejects.toMatchObject({ code: "validation" });
  });
});

describe("createToolRunHandler (action_impact)", () => {
  const TEMP: string[] = [];
  afterEach(() => {
    for (const dir of TEMP.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it("сопоставляет аннотации проекта с позициями, нейро и трафиком, пишет CSV", async () => {
    const { store, state } = createMemoryStore();
    const projectId = randomUUID();
    state.projectDomains.set(projectId, "site.test");
    await store.createProjectEvent({
      projectId,
      date: "2026-12-10",
      title: "Релиз каталога",
      kind: "release",
    });
    const snapshot = (date: string, organicPosition: number | null) => ({
      keywordId: "k1",
      phrase: "окна",
      date,
      engine: "yandex",
      region: "213",
      device: "desktop",
      organicPosition,
      rankingUrl: null,
      ourUrls: [],
      status: "found",
    });
    state.positionSnapshots.push(snapshot("2026-12-06", 20), snapshot("2026-12-12", 10));
    const metric = (date: string, mentionRate: number) => ({
      id: `n-${date}`,
      projectId,
      setId: "s1",
      engine: "chatgpt",
      date,
      promptsChecked: 10,
      mentionRate,
      citationRate: null,
      avgSourcePosition: null,
      sov: null,
      sovTracked: null,
      geoRank: null,
      baseSize: 10,
      breakdown: {},
      trackedSetHash: null,
    });
    state.neuroMetrics.push(metric("2026-12-06", 0.1), metric("2026-12-12", 0.3));
    const day = (date: string, sessions: number) => ({
      projectId,
      date,
      source: "metrika" as const,
      channel: "all",
      sessions,
      users: sessions,
      goals: {},
    });
    state.trafficDaily.push(day("2026-12-06", 100), day("2026-12-12", 150));

    const reportsDir = mkdtempSync(join("C:/Temp/opencode", "action-impact-"));
    TEMP.push(reportsDir);
    const { ctx, job } = createTestContext({
      kind: "tool_run",
      payload: { toolId: "action_impact", projectId, periodDays: 90, windowDays: 5 },
      reportsDir,
    });

    const result = await createToolRunHandler(store).handle(ctx);
    expect(result?.completeness).toBe(1);
    const report = state.manifests.get(job.runId)?.actionImpact as {
      rows: Array<{
        date: string;
        kind: string;
        status: string;
        delta: { positionAvg: number | null; mentionRate: number | null; sessions: number | null };
      }>;
      csvPath: string;
    };
    expect(report.rows).toHaveLength(1);
    expect(report.rows[0]).toMatchObject({
      date: "2026-12-10",
      kind: "release",
      status: "ok",
      delta: { positionAvg: -10, mentionRate: 0.2, sessions: 50 },
    });
    expect(existsSync(report.csvPath)).toBe(true);
    expect(readFileSync(report.csvPath, "utf8").split("\n")[0]).toContain("action_date,kind,title");
    expect(state.reports.at(-1)).toMatchObject({ template: "action_impact", format: "csv" });
  });

  it("без аннотаций — полнота 0 и заметка про таймлайн", async () => {
    const { store, state } = createMemoryStore();
    const projectId = randomUUID();
    state.projectDomains.set(projectId, "site.test");
    const reportsDir = mkdtempSync(join("C:/Temp/opencode", "action-impact-empty-"));
    TEMP.push(reportsDir);
    const { ctx, job } = createTestContext({
      kind: "tool_run",
      payload: { toolId: "action_impact", projectId },
      reportsDir,
    });

    const result = await createToolRunHandler(store).handle(ctx);
    expect(result?.completeness).toBe(0);
    const report = state.manifests.get(job.runId)?.actionImpact as { notes: string[]; rows: unknown[] };
    expect(report.rows).toEqual([]);
    expect(report.notes.join(" ")).toContain("нет аннотаций проекта");
  });
});

describe("createToolRunHandler (prompt_research)", () => {
  const TEMP: string[] = [];
  afterEach(() => {
    for (const dir of TEMP.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it("строит промпты из ядра, сохраняет набор и CSV", async () => {
    const { store, state } = createMemoryStore();
    const projectId = randomUUID();
    const setId = randomUUID();
    state.projectDomains.set(projectId, "site.test");
    state.keywordRows.push(
      { keywordId: "k1", setId, projectId, phrase: "купить пластиковые окна", region: null, engine: null, deviceDefault: null },
      { keywordId: "k2", setId, projectId, phrase: "как выбрать пластиковые окна", region: null, engine: null, deviceDefault: null },
    );
    state.wordstatFrequencies.push({
      phrase: "купить пластиковые окна",
      region: "213",
      freqType: "base",
      shows: 1_500,
      collectedAt: new Date(),
    });
    const reportsDir = mkdtempSync(join("C:/Temp/opencode", "prompt-research-"));
    TEMP.push(reportsDir);
    const { ctx, job } = createTestContext({
      kind: "tool_run",
      payload: {
        toolId: "prompt_research",
        projectId,
        keywordSetId: setId,
        region: "213",
        saveAsSet: true,
        setName: "GEO из ядра",
      },
      reportsDir,
    });

    const result = await createToolRunHandler(store).handle(ctx);
    expect(result?.completeness).toBe(1);
    const report = state.manifests.get(job.runId)?.promptResearch as {
      totals: { phrases: number; clusters: number; prompts: number; withFrequency: number };
      setId: string | null;
      savedPrompts: number;
      csvPath: string;
    };
    expect(report.totals).toMatchObject({ phrases: 2, clusters: 2, withFrequency: 1 });
    expect(report.totals.prompts).toBeGreaterThan(0);
    expect(report.setId).not.toBeNull();
    expect(report.savedPrompts).toBe(report.totals.prompts);

    const savedSet = state.neuroPromptSets.find((row) => row.id === report.setId);
    expect(savedSet).toMatchObject({ name: "GEO из ядра", domain: "site.test", region: "213" });
    expect(state.neuroPrompts.length).toBe(report.savedPrompts);
    expect(state.neuroPrompts[0]?.intentTag).toBeTruthy();

    expect(existsSync(report.csvPath)).toBe(true);
    expect(readFileSync(report.csvPath, "utf8").split("\n")[0]).toContain("cluster,leader,frequency");
    expect(state.reports.at(-1)).toMatchObject({ template: "prompt_research", format: "csv" });
  });

  it("без keywordSetId — validation", async () => {
    const { store } = createMemoryStore();
    const { ctx } = createTestContext({ kind: "tool_run", payload: { toolId: "prompt_research", projectId: randomUUID() } });
    await expect(createToolRunHandler(store).handle(ctx)).rejects.toMatchObject({ code: "validation" });
  });
});

describe("createToolRunHandler (brand_perception)", () => {
  const TEMP: string[] = [];
  afterEach(() => {
    for (const dir of TEMP.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it("извлекает тезисы о бренде, агрегирует тон и пишет CSV", async () => {
    const { store, state } = createMemoryStore();
    const projectId = randomUUID();
    const setId = randomUUID();
    const promptId = randomUUID();
    state.projectDomains.set(projectId, "acme.ru");
    state.neuroPromptSets.push({
      id: setId,
      projectId,
      name: "Основной",
      brand: "Acme",
      domain: "acme.ru",
      competitors: [],
      region: null,
      language: "ru",
    });
    state.neuroPrompts.push({
      id: promptId,
      setId,
      text: "лучшие окна",
      intentName: null,
      variations: [],
      intentTag: null,
      priority: 0,
      status: "active",
    });
    const aiCheck = (overrides: Record<string, unknown>) => ({
      id: randomUUID(),
      promptId,
      engine: "chatgpt",
      region: null,
      checkedAt: new Date(),
      answerRef: null,
      screenshotRef: null,
      answerText: null,
      sources: [],
      brandMentions: {},
      competitorMentions: {},
      fanoutQueries: [],
      siteCited: false,
      siteSourcePosition: null,
      sentimentAspects: {},
      status: "ok",
      sessionId: null,
      ...overrides,
    });
    state.aiChecks.push(
      aiCheck({
        answerText: "Acme предлагает быструю доставку.",
        sentiment: "positive",
        sentimentScore: 0.5,
      }),
      aiCheck({ engine: "yandex", answerText: null, sentiment: null }),
    );
    const reportsDir = mkdtempSync(join("C:/Temp/opencode", "brand-perception-"));
    TEMP.push(reportsDir);
    const { ctx, job } = createTestContext({
      kind: "tool_run",
      payload: { toolId: "brand_perception", projectId, periodDays: 30 },
      reportsDir,
    });

    const result = await createToolRunHandler(store).handle(ctx);
    expect(result?.completeness).toBe(1);
    const report = state.manifests.get(job.runId)?.brandPerception as {
      brand: string | null;
      checks: { total: number; withText: number; mentioning: number };
      claims: Array<{ claim: string; tone: string; count: number }>;
      csvPath: string;
    };
    expect(report.brand).toBe("Acme");
    expect(report.checks).toEqual({ total: 2, withText: 1, mentioning: 1 });
    expect(report.claims).toEqual([
      expect.objectContaining({ tone: "positive", count: 1 }),
    ]);
    expect(existsSync(report.csvPath)).toBe(true);
    expect(readFileSync(report.csvPath, "utf8").split("\n")[0]).toBe("claim,tone,count,engines,example,prompts");
    expect(state.reports.at(-1)).toMatchObject({ template: "brand_perception", format: "csv" });
  });

  it("без projectId — validation", async () => {
    const { store } = createMemoryStore();
    const { ctx } = createTestContext({ kind: "tool_run", payload: { toolId: "brand_perception" } });
    await expect(createToolRunHandler(store).handle(ctx)).rejects.toMatchObject({ code: "validation" });
  });
});
