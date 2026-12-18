import { describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import type { Transport } from "@seo/crawler";
import {
  createMemoryStore,
  createTestContext,
  fullPage,
  htmlResponse,
  mapTransport,
  resolvePublic,
} from "./test-support";
import { createCrawlHandler, crawlScopeFor } from "./crawl";
import type { RenderTransport } from "../browser/render-transport";

describe("createCrawlHandler", () => {
  it("обходит сайт, пишет страницы/ссылки/находки/скор", async () => {
    const { store, state } = createMemoryStore();
    const { ctx } = createTestContext({
      payload: { url: "https://site.test/", limit: 10 },
    });
    const transport = mapTransport({
      "https://site.test/robots.txt": htmlResponse("", {
        headers: { "content-type": "text/plain" },
      }),
      "https://site.test/": fullPage(
        "Главная",
        '<a href="/a">A</a><a href="https://other.test/x">O</a>',
      ),
      "https://site.test/a": fullPage("Страница A", '<a href="/">home</a>'),
    });

    const handler = createCrawlHandler(store, { transport, resolveHost: resolvePublic });
    const result = await handler.handle(ctx);

    expect(result?.completeness).toBe(1);
    expect(state.clearedRuns).toEqual([ctx.job.runId]);
    expect([...state.pages.values()].map((row) => row.url)).toEqual([
      "https://site.test/",
      "https://site.test/a",
    ]);
    expect(state.links).toHaveLength(3);
    expect(state.links.filter((link) => link.internal)).toHaveLength(2);
    expect(state.scores).toHaveLength(1);
    expect(state.scores[0]?.kind).toBe("seo");
    expect(state.scores[0]?.scoringVersion).toBe("1.0.0");
    expect(state.findings.every((finding) => finding.url !== null)).toBe(true);
    expect(state.pages.size).toBe(2);
    const stored = [...state.pages.values()][0];
    expect(stored?.meta.title).toBe("Главная");
    expect(typeof stored?.meta.wordCount).toBe("number");
    expect(stored?.meta.checkedRuleIds).toEqual(expect.arrayContaining(["title_missing", "canonical_missing", "h1_missing"]));
  });

  it("после удаления тегов не засчитывает повторную проверку длины Title и Description", async () => {
    const { store, state } = createMemoryStore();
    const { ctx } = createTestContext({ payload: { url: "https://site.test/", limit: 1 } });
    const transport = mapTransport({
      "https://site.test/robots.txt": "",
      "https://site.test/": "<html><body>Без метатегов</body></html>",
    });
    await createCrawlHandler(store, { transport, resolveHost: resolvePublic }).handle(ctx);
    const ids = [...state.pages.values()][0]?.meta.checkedRuleIds;
    expect(ids).toEqual(expect.arrayContaining(["title_missing", "description_missing"]));
    expect(ids).not.toContain("title_length");
    expect(ids).not.toContain("description_length");
  });

  it("не отмечает правила HTML как проверенные для другого типа документа", async () => {
    const { store, state } = createMemoryStore();
    const { ctx } = createTestContext({ payload: { url: "https://site.test/", limit: 1 } });
    const transport = mapTransport({
      "https://site.test/robots.txt": "",
      "https://site.test/": htmlResponse("plain", { headers: { "content-type": "text/plain" } }),
    });
    await createCrawlHandler(store, { transport, resolveHost: resolvePublic }).handle(ctx);
    expect(state.pages.size).toBe(1);
    expect([...state.pages.values()][0]?.meta.checkedRuleIds).toBeUndefined();
  });

  it.each([
    ["нет разметки", "", ["schema_missing"]],
    ["блок не закрыт", '<script type="application/ld+json">{', ["schema_missing"]],
    ["только микроданные", '<div itemscope itemtype="https://schema.org/Product"></div>', ["schema_missing"]],
    ["пустой JSON-LD и микроданные", '<script type="application/ld+json">{}</script><div itemtype="https://schema.org/Product"></div>',
      ["schema_invalid_jsonld", "schema_missing"]],
    ["тип без правил обязательных полей", '<script type="application/ld+json">{"@type":"Thing"}</script>',
      ["schema_invalid_jsonld", "schema_missing"]],
    ["ошибка разбора", '<script type="application/ld+json">{oops}</script>', ["schema_invalid_jsonld"]],
    ["валидный товар", '<script type="application/ld+json">{"@type":"Product","name":"А","offers":{}}</script>',
      ["schema_invalid_jsonld", "schema_missing", "schema_missing_properties"]],
  ] as const)("отмечает только выполненные проверки Schema.org, если %s", async (_, markup, expected) => {
    const { store, state } = createMemoryStore();
    const { ctx } = createTestContext({ payload: { url: "https://site.test/", limit: 1 } });
    const transport = mapTransport({
      "https://site.test/robots.txt": "",
      "https://site.test/": fullPage("Каталог", markup),
    });
    await createCrawlHandler(store, { transport, resolveHost: resolvePublic }).handle(ctx);
    const ids = [...state.pages.values()][0]?.meta.checkedRuleIds;
    expect(Array.isArray(ids) && ids.filter((id) => id.startsWith("schema_")).sort()).toEqual(expected);
  });

  it("пишет evidence страниц и связывает findings", async () => {
    const { store, state } = createMemoryStore();
    const { ctx } = createTestContext({
      payload: { url: "https://site.test/", limit: 10 },
    });
    const transport = mapTransport({
      "https://site.test/robots.txt": htmlResponse("", {
        headers: { "content-type": "text/plain" },
      }),
      "https://site.test/": htmlResponse(fullPage("Главная"), {
        headers: {
          "content-type": "text/html; charset=utf-8",
          "set-cookie": "session=secret",
          authorization: "Bearer secret",
        },
      }),
    });

    const handler = createCrawlHandler(store, { transport, resolveHost: resolvePublic });
    await handler.handle(ctx);

    const pages = [...state.pages.values()];
    expect(pages).toHaveLength(1);
    const sha = pages[0]?.evidenceRef;
    expect(sha).toBeTruthy();

    const object = state.evidence.get(sha!);
    expect(object).toBeDefined();
    expect(object?.kind).toBe("page");
    expect(object?.refcount).toBe(1);
    expect(object?.path).toBe(`${sha!.slice(0, 2)}/${sha!}.json.gz`);
    expect(object?.expiresAt).toBeInstanceOf(Date);

    // Файл реально лежит в EVIDENCE_DIR и не выходит за его пределы.
    const absolute = resolve(ctx.env.EVIDENCE_DIR, object!.path);
    expect(existsSync(absolute)).toBe(true);

    // Все находки по этой странице ссылаются на её evidence.
    expect(state.findings.length).toBeGreaterThan(0);
    expect(state.findings.every((finding) => finding.evidenceRefs.includes(sha!))).toBe(true);
  });

  it("не пишет evidence при evidence=null", async () => {
    const { store, state } = createMemoryStore();
    const { ctx } = createTestContext({ payload: { url: "https://site.test/", limit: 5 } });
    const transport = mapTransport({
      "https://site.test/robots.txt": htmlResponse("", {
        headers: { "content-type": "text/plain" },
      }),
      "https://site.test/": fullPage("Главная"),
    });

    const handler = createCrawlHandler(store, {
      transport,
      resolveHost: resolvePublic,
      evidence: null,
    });
    await handler.handle(ctx);

    expect(state.evidence.size).toBe(0);
    expect([...state.pages.values()][0]?.evidenceRef).toBeNull();
    expect(state.findings.every((finding) => finding.evidenceRefs.length === 0)).toBe(true);
  });

  it("требует payload.url", async () => {
    const { store } = createMemoryStore();
    const { ctx } = createTestContext({ payload: {} });
    const handler = createCrawlHandler(store, { transport: mapTransport({}) });
    await expect(handler.handle(ctx)).rejects.toMatchObject({
      name: "JobError",
      code: "validation",
    });
  });

  it("отвергает нечисловой limit", async () => {
    const { store } = createMemoryStore();
    const { ctx } = createTestContext({ payload: { url: "https://site.test/", limit: 0 } });
    const handler = createCrawlHandler(store, { transport: mapTransport({}) });
    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "validation" });
  });

  it("browser-lane без renderJs честно отказывает", async () => {
    const { store } = createMemoryStore();
    const { ctx } = createTestContext({
      payload: { url: "https://site.test/" },
      lane: "browser",
    });
    const handler = createCrawlHandler(store, { transport: mapTransport({}) });
    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "engine_unavailable" });
  });

  it("renderJs=true: browser-lane обходит страницу через рендер-транспорт", async () => {
    const { store, state } = createMemoryStore();
    const { ctx } = createTestContext({
      payload: { url: "https://site.test/", limit: 5, renderJs: true },
      lane: "browser",
    });
    let closed = false;
    const base = mapTransport({
      "https://site.test/": fullPage("Рендер JS", "<h1>Вставлено скриптом</h1>"),
    });
    const renderTransport = Object.assign(base, {
      close: async () => {
        closed = true;
      },
    }) as RenderTransport;
    const handler = createCrawlHandler(store, {
      resolveHost: resolvePublic,
      renderTransportFactory: async () => renderTransport,
    });
    const result = await handler.handle(ctx);
    expect(result?.completeness).toBe(1);
    expect([...state.pages.values()][0]?.rendered).toBe(true);
    expect([...state.pages.values()][0]?.meta.title).toBe("Рендер JS");
    expect(closed).toBe(true);
  });

  it("robots.txt, запрещающий старт, даёт no_rights", async () => {
    const { store } = createMemoryStore();
    const { ctx } = createTestContext({ payload: { url: "https://site.test/", limit: 5 } });
    const transport = mapTransport({
      "https://site.test/robots.txt": htmlResponse("User-agent: *\nDisallow: /\n", {
        headers: { "content-type": "text/plain" },
      }),
    });
    const handler = createCrawlHandler(store, { transport, resolveHost: resolvePublic });
    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "no_rights" });
  });

  it("сетевая ошибка старта → network_error", async () => {
    const { store } = createMemoryStore();
    const { ctx } = createTestContext({ payload: { url: "https://site.test/", limit: 5 } });
    const transport: Transport = async () => {
      throw new Error("boom");
    };
    const handler = createCrawlHandler(store, { transport, resolveHost: resolvePublic });
    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "network_error" });
  });

  it("отмена до старта → cancelled", async () => {
    const { store } = createMemoryStore();
    const { ctx, controller } = createTestContext({
      payload: { url: "https://site.test/", limit: 5 },
    });
    controller.abort();
    const handler = createCrawlHandler(store, { transport: mapTransport({}) });
    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "cancelled" });
  });

  it("не ходит, если run уже отменён", async () => {
    const { store } = createMemoryStore();
    const { ctx } = createTestContext({
      payload: { url: "https://site.test/", limit: 5 },
      runStatus: "cancelled",
    });
    const handler = createCrawlHandler(store, { transport: mapTransport({}) });
    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "cancelled" });
  });

  it("mode=site_structure пишет дерево в manifest и уважает scope=folder", async () => {
    const { store, state } = createMemoryStore();
    const { ctx, job } = createTestContext({
      payload: { url: "https://site.test/docs", limit: 10, mode: "site_structure", scope: "folder" },
    });
    const transport = mapTransport({
      "https://site.test/robots.txt": htmlResponse("", {
        headers: { "content-type": "text/plain" },
      }),
      "https://site.test/docs": fullPage(
        "Документация",
        '<a href="/docs/a">A</a><a href="/docs/b">B</a><a href="/blog/c">C</a>',
      ),
      "https://site.test/docs/a": fullPage("A"),
      "https://site.test/docs/b": fullPage("B"),
      "https://site.test/blog/c": fullPage("C"),
    });

    const handler = createCrawlHandler(store, { transport, resolveHost: resolvePublic });
    await handler.handle(ctx);

    expect([...state.pages.values()].map((row) => row.url)).toEqual([
      "https://site.test/docs",
      "https://site.test/docs/a",
      "https://site.test/docs/b",
    ]);

    const structure = state.manifests.get(job.runId)?.siteStructure as Record<string, unknown>;
    expect(structure.urlCount).toBe(3);
    expect(structure.origin).toBe("https://site.test");
    const tree = structure.tree as { children: Array<Record<string, unknown>> };
    expect(tree.children.map((node) => node.name)).toEqual(["docs"]);
    expect(tree.children[0]?.pageCount).toBe(3);
  });

  it("обычный краул не пишет manifest.siteStructure", async () => {
    const { store, state } = createMemoryStore();
    const { ctx, job } = createTestContext({
      payload: { url: "https://site.test/", limit: 5 },
    });
    const transport = mapTransport({
      "https://site.test/robots.txt": htmlResponse("", {
        headers: { "content-type": "text/plain" },
      }),
      "https://site.test/": fullPage("Главная"),
    });
    const handler = createCrawlHandler(store, { transport, resolveHost: resolvePublic });
    await handler.handle(ctx);
    expect(state.manifests.get(job.runId)).toBeUndefined();
  });
});

describe("crawlScopeFor", () => {
  it("по умолчанию домен без поддоменов", () => {
    expect(crawlScopeFor({}, "https://site.test/")).toEqual({
      kind: "domain",
      startUrl: "https://site.test/",
      includeSubdomains: false,
    });
  });

  it("subdomain и includeSubdomains передаются как есть", () => {
    expect(crawlScopeFor({ scope: "subdomain" }, "https://sub.site.test/")).toEqual({
      kind: "subdomain",
      startUrl: "https://sub.site.test/",
    });
    expect(crawlScopeFor({ includeSubdomains: true }, "https://site.test/")).toMatchObject({
      kind: "domain",
      includeSubdomains: true,
    });
  });

  it("folder берёт folderPath из payload либо из path стартового URL", () => {
    expect(
      crawlScopeFor({ scope: "folder", folderPath: "/docs/" }, "https://site.test/docs/a"),
    ).toMatchObject({ kind: "folder", folderPath: "/docs/" });

    expect(crawlScopeFor({ scope: "folder" }, "https://site.test/docs/a")).toMatchObject({
      kind: "folder",
      folderPath: "/docs",
    });
  });

  it("корень сайта не даёт folderPath", () => {
    const spec = crawlScopeFor({ scope: "folder" }, "https://site.test/");
    expect(spec.kind).toBe("folder");
    expect("folderPath" in spec).toBe(false);
  });
});
