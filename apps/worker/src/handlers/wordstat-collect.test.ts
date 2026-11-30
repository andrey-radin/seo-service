import { describe, expect, it } from "vitest";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { createWordstatCollectHandler, parseWordstatSummary, scrapeWordstatTables, type ChromiumLike } from "./wordstat-collect";
import { createTestContext } from "./test-support";
import type { DomainStore } from "./store";
import { JobError } from "@seo/shared";

/** F-T2-04: browser-lane сбор частотности вордсата через экспорт кукисов. */

interface CollectedRow {
  phrase: string;
  region: string;
  freqType: string;
  shows: number;
}

function fakeStore(): { store: DomainStore; rows: CollectedRow[]; origins: string[] } {
  const rows: CollectedRow[] = [];
  const origins: string[] = [];
  const store = {
    saveWordstatFrequencies: async (input: { entries: CollectedRow[]; originProjectRef: string }) => {
      rows.push(...input.entries);
      origins.push(input.originProjectRef);
      return input.entries.length;
    },
  } as unknown as DomainStore;
  return { store, rows, origins };
}

function writeCookiesFile(): string {
  const path = resolve("C:/Temp/opencode/wordstat-session-cookies.test.json");
  mkdirSync(resolve(path, ".."), { recursive: true });
  writeFileSync(path, JSON.stringify({ cookies: [
    { name: "yandexuid", value: "1", domain: ".yandex.ru", path: "/" },
    { name: "L", value: "abc", domain: ".passport.yandex.ru", path: "/" },
  ] }));
  return path;
}

describe("scrapeWordstatTables", () => {
  it("парсит «Число запросов» и фразы из строк экспорта", () => {
    const rows = scrapeWordstatTables([
      "72345\tкупить котлы",
      "12 000\tкотлов купить",
      "no number here\tфраза без числа",
      "",
    ]);
    expect(rows).toEqual([
      { phrase: "купить котлы", shows: 72345 },
      { phrase: "котлов купить", shows: 12000 },
    ]);
  });
});

describe("parseWordstatSummary", () => {
  it("extracts the exact seed frequency from the summary period", () => {
    expect(parseWordstatSummary(
      "Общее число запросов конденсат в газовом котле за 23.10.2026 – 21.11.2026: 730 Скачать",
      "конденсат в газовом котле",
    )).toEqual({ phrase: "конденсат в газовом котле", shows: 730 });
  });

  it("returns null when Wordstat does not expose a numeric summary", () => {
    expect(parseWordstatSummary("Нет данных", "wolf")).toBeNull();
  });
});

describe("createWordstatCollectHandler", () => {
  it("service lane отвергается: сессия только в browser-lane", async () => {
    const { store } = fakeStore();
    const handler = createWordstatCollectHandler(store);
    const { ctx } = createTestContext({
      kind: "wordstat_collect",
      payload: { phrases: ["купить котлы"], region: "213" },
      lane: "service",
    });
    const error = await handler.handle(ctx).catch((error) => error);
    expect(error).toBeInstanceOf(JobError);
    expect(error.code).toBe("engine_unavailable");
    expect(error.detail).toContain("browser-lane");
  });

  it("некорректный payload — validation", async () => {
    const { store } = fakeStore();
    const handler = createWordstatCollectHandler(store);
    const { ctx } = createTestContext({ kind: "wordstat_collect", payload: { region: "213" }, lane: "browser" });
    const error = await handler.handle(ctx).catch((error) => error);
    expect(error).toBeInstanceOf(JobError);
    expect(error.code).toBe("validation");
  });

  it("нет файла кукисов — source_unavailable", async () => {
    const { store } = fakeStore();
    const handler = createWordstatCollectHandler(store, { cookiesPath: "C:\\nonexistent-wordstat-cookies.json" });
    const { ctx } = createTestContext({
      kind: "wordstat_collect",
      payload: { phrases: ["купить котлы"], region: "213" },
      lane: "browser",
    });
    const error = await handler.handle(ctx).catch((error) => error);
    expect(error).toBeInstanceOf(JobError);
    expect(error.code).toBe("source_unavailable");
    expect(error.detail).toContain("файл кукисов вордстата недоступен");
  });

  it("нет chromium — source_unavailable", async () => {
    const { store } = fakeStore();
    const handler = createWordstatCollectHandler(store, { cookiesPath: writeCookiesFile(), chromium: null });
    const { ctx } = createTestContext({
      kind: "wordstat_collect",
      payload: { phrases: ["купить котлы"], region: "213" },
      lane: "browser",
    });
    const error = await handler.handle(ctx).catch((error) => error);
    expect(error).toBeInstanceOf(JobError);
    expect(error.code).toBe("source_unavailable");
    expect(error.detail).toContain("playwright-core");
  });

  it("не сообщает успех, если Wordstat не вернул ни одной строки", async () => {
    const { store, rows } = fakeStore();
    const page = {
      fill: async () => undefined,
      press: async () => undefined,
      goto: async () => undefined,
      waitForTimeout: async () => undefined,
      close: async () => undefined,
      evaluate: async () => [],
    };
    const context = { addCookies: async () => undefined, newPage: async () => page, close: async () => undefined };
    const chromium = { launch: async () => ({ newContext: async () => context, close: async () => undefined }) } as unknown as ChromiumLike;
    const handler = createWordstatCollectHandler(store, { cookiesPath: writeCookiesFile(), chromium, rowTimeoutMs: 1 });
    const { ctx } = createTestContext({
      kind: "wordstat_collect",
      payload: { phrases: ["купить котлы"], region: "213" },
      lane: "browser",
    });

    const error = await handler.handle(ctx).catch((error) => error);
    expect(error).toBeInstanceOf(JobError);
    expect(error.code).toBe("source_unavailable");
    expect(error.detail).toContain("ни одной");
    expect(rows).toEqual([]);
  });

  it("собирает частотности в store из таблиц", async () => {
    const { store, rows, origins } = fakeStore();
    const page = {
      fill: async () => undefined,
      press: async () => undefined,
      goto: async () => undefined,
      waitForTimeout: async () => undefined,
      close: async () => undefined,
      evaluate: async () => ["72345\tкупить котлы", "12000\tкотлов купить"],
    };
    const context = {
      addCookies: async (cookies: unknown[]) => {
        expect(cookies).toEqual([
          { name: "yandexuid", value: "1", domain: ".yandex.ru", path: "/" },
          { name: "L", value: "abc", domain: ".passport.yandex.ru", path: "/" },
        ]);
      },
      newPage: async () => page,
      close: async () => undefined,
    };
    const chromium = { launch: async (options?: unknown) => {
      expect(options).toMatchObject({ headless: true, executablePath: "C:/chrome.exe" });
      return {
        newContext: async (options?: unknown) => {
          expect(options).toEqual({ storageState: "C:/wordstat-state.json" });
          return context;
        },
        close: async () => undefined,
      };
    } } as unknown as ChromiumLike;

    const handler = createWordstatCollectHandler(store, {
      cookiesPath: writeCookiesFile(),
      chromium,
      executablePath: "C:/chrome.exe",
      storageStatePath: "C:/wordstat-state.json",
    });
    const { ctx } = createTestContext({
      kind: "wordstat_collect",
      payload: { phrases: ["купить котлы", "котлов купить"], region: "213" },
      lane: "browser",
    });
    const result = await handler.handle(ctx);
    expect(result).toEqual({ completeness: 1 });
    // Фейк страницы возвращает одинаковые строки на каждый запрос: 2 фразы × 2 строки.
    expect(rows.map((row) => row.phrase)).toEqual([
      "купить котлы",
      "котлов купить",
      "купить котлы",
      "котлов купить",
    ]);
    expect(rows.map((row) => row.shows)).toEqual([72345, 12000, 72345, 12000]);
    expect(rows[0]?.region).toBe("213");
    expect(rows[0]?.freqType).toBe("base");
    expect(origins[0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  });
});
