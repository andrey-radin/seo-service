import { describe, expect, it } from "vitest";
import type { NeuroAskInput, NeuroAskResult, NeuroEngine, NeuroTransport } from "@seo/neuro";
import {
  createParserCanaryHandler,
  type ParserCanaryReport,
} from "./parser-canary";
import { createMemoryStore, createTestContext, type MemoryStoreState } from "./test-support";

/**
 * Патч v3.8.1 §4: canary парсеров. Транспорт мокается: ok-ответ с текстом
 * заданной длины и числом ссылок, ошибки — как в neuro-check.
 */

const NOW = new Date("2026-03-31T12:00:00.000Z");

function seedSession(state: MemoryStoreState, engine: NeuroEngine, status = "active"): void {
  state.browserSessions.push({
    id: `${engine}-${state.browserSessions.length}`,
    purpose: "neuro",
    engine,
    projectId: null,
    profilePath: `C:/profiles/${engine}`,
    status,
    lastSuccessAt: null,
    lastError: null,
    volumeEncrypted: true,
    createdAt: NOW,
  });
}

interface FakeTransport extends NeuroTransport {
  calls: NeuroAskInput[];
}

/**
 * answerLength управляет drift: golden chatgpt = 1200 символов;
 * 1250 — в пределах порога, 300 — drift 75%.
 */
function askTransport(
  results: Partial<Record<NeuroEngine, NeuroAskResult>>,
): FakeTransport {
  const calls: NeuroAskInput[] = [];
  return {
    id: "fake",
    calls,
    async ask(input) {
      calls.push(input);
      const found = results[input.engine];
      if (found !== undefined) return found;
      const text = "Ответ канарейки. ".repeat(10); // ~170 символов, links 0
      return {
        ok: true,
        snapshot: {
          engine: input.engine,
          finalUrl: "https://engine.test/",
          html: `<p>${text}</p>`,
          text,
          links: [],
          screenshotBase64: null,
          capturedAt: NOW.toISOString(),
        },
      };
    },
  };
}

function reportOf(state: MemoryStoreState, runId: string): ParserCanaryReport {
  return state.manifests.get(runId)?.parserCanary as ParserCanaryReport;
}

describe("parser_canary handler (патч v3.8.1 §4)", () => {
  it("структура в пределах golden — health ok, drift не зафиксирован", async () => {
    const { store, state } = createMemoryStore();
    seedSession(state, "chatgpt");
    // ~1280 символов в 4 абзацах, 4 ссылки — близко к golden chatgpt (1200/4/4).
    const para = "Ответ канарейки для проверки структуры. ".repeat(8); // 328 симв.
    const text = [para, para, para, para].join("\n\n");
    const links = Array.from({ length: 4 }, (_, i) => ({
      href: `https://src.test/${i}`,
      text: `источник ${i}`,
    }));
    const transport = askTransport({
      chatgpt: {
        ok: true,
        snapshot: {
          engine: "chatgpt",
          finalUrl: "https://chatgpt.test/",
          html: text,
          text,
          links,
          screenshotBase64: null,
          capturedAt: NOW.toISOString(),
        },
      },
    });

    const { ctx, job } = createTestContext({
      kind: "parser_canary",
      lane: "browser",
      payload: { engines: ["chatgpt"] },
    });
    const result = (await createParserCanaryHandler(store, {
      transport,
      now: () => NOW,
    }).handle(ctx)) as { completeness?: number };

    const report = reportOf(state, job.runId);
    expect(report.entries[0]?.outcome).toBe("ok");
    expect(report.entries[0]?.healthStatus).toBe("ok");
    expect(report.drifted).toHaveLength(0);
    expect(state.neuroEngineHealth[0]).toMatchObject({ engine: "chatgpt", status: "ok" });
    expect(result.completeness).toBe(1);
  });

  it("пропали источники / короткий ответ — drifted + запись в health", async () => {
    const { store, state } = createMemoryStore();
    seedSession(state, "chatgpt");
    seedSession(state, "perplexity");
    // chatgpt: длина 300 против golden 1200 (75% отклонение).
    const transport = askTransport({
      chatgpt: {
        ok: true,
        snapshot: {
          engine: "chatgpt",
          finalUrl: "https://chatgpt.test/",
          html: "короткий ответ",
          text: "короткий ответ",
          links: [],
          screenshotBase64: null,
          capturedAt: NOW.toISOString(),
        },
      },
      // perplexity: hasSources=false при golden hasSources=true.
      perplexity: {
        ok: true,
        snapshot: {
          engine: "perplexity",
          finalUrl: "https://pplx.test/",
          html: "ответ без источников",
          text: "ответ без источников",
          links: [],
          screenshotBase64: null,
          capturedAt: NOW.toISOString(),
        },
      },
    });

    const { ctx, job } = createTestContext({
      kind: "parser_canary",
      lane: "browser",
      payload: { engines: ["chatgpt", "perplexity"] },
    });
    await createParserCanaryHandler(store, { transport, now: () => NOW }).handle(ctx);

    const report = reportOf(state, job.runId);
    expect(report.drifted.sort()).toEqual(["chatgpt", "perplexity"]);
    expect(report.entries[0]?.healthStatus).toBe("drifted");
    expect(report.entries[0]?.driftPercent).toBeGreaterThan(20);
    expect(state.neuroEngineHealth).toHaveLength(2);
    expect(state.emittedNotifications).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "parser_drift", actionRequired: true }),
    ]));
    expect(state.neuroEngineHealth.every((row) => row.status === "drifted")).toBe(true);
    expect(report.notes.some((note) => note.includes("drift"))).toBe(true);
  });

  it("login_required/captcha — состояние сессии, health не меняется", async () => {
    const { store, state } = createMemoryStore();
    seedSession(state, "yandex");
    const transport = askTransport({
      yandex: { ok: false, status: "captcha", reason: "SmartCaptcha" },
    });

    const { ctx, job } = createTestContext({
      kind: "parser_canary",
      lane: "browser",
      payload: { engines: ["yandex"] },
    });
    await createParserCanaryHandler(store, { transport, now: () => NOW }).handle(ctx);

    const report = reportOf(state, job.runId);
    expect(report.entries[0]?.outcome).toBe("captcha");
    expect(report.drifted).toHaveLength(0);
    expect(state.neuroEngineHealth).toHaveLength(0);
  });

  it("нет активной сессии — unavailable, canary не ходит в транспорт", async () => {
    const { store, state } = createMemoryStore();
    seedSession(state, "deepseek", "login_required");
    const transport = askTransport({});

    const { ctx, job } = createTestContext({
      kind: "parser_canary",
      lane: "browser",
      payload: { engines: ["deepseek"] },
    });
    await createParserCanaryHandler(store, { transport, now: () => NOW }).handle(ctx);

    const report = reportOf(state, job.runId);
    expect(report.entries[0]?.outcome).toBe("unavailable");
    expect(transport.calls).toHaveLength(0);
  });

  it("service-lane запрещён (§28.28)", async () => {
    const { store } = createMemoryStore();
    const { ctx } = createTestContext({ kind: "parser_canary", lane: "service", payload: {} });
    await expect(
      createParserCanaryHandler(store, { transport: askTransport({}), now: () => NOW }).handle(ctx),
    ).rejects.toMatchObject({ code: "engine_unavailable" });
  });
});
