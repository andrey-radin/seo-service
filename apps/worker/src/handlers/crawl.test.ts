import { describe, expect, it } from "vitest";
import type { Transport } from "@seo/crawler";
import {
  createMemoryStore,
  createTestContext,
  fullPage,
  htmlResponse,
  mapTransport,
  resolvePublic,
} from "./test-support";
import { createCrawlHandler } from "./crawl";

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

  it("не уходит в browser lane без реализации рендера", async () => {
    const { store } = createMemoryStore();
    const { ctx } = createTestContext({
      payload: { url: "https://site.test/" },
      lane: "browser",
    });
    const handler = createCrawlHandler(store, { transport: mapTransport({}) });
    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "engine_unavailable" });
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
});
