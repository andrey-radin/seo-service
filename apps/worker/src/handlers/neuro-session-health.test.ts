import { describe, expect, it } from "vitest";
import type {
  NeuroEngine,
  NeuroProbeInput,
  NeuroProbeResult,
  NeuroTransport,
} from "@seo/neuro";
import {
  createNeuroSessionHealthHandler,
  type NeuroSessionHealthReport,
} from "./neuro-session-health";
import { createMemoryStore, createTestContext, type MemoryStoreState } from "./test-support";

/** F-T2-19 §13.2: health-check нейро-сессий — фикстуры транспорта, без браузера. */

const PROJECT = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2026-03-31T12:00:00.000Z");

function seedSession(
  state: MemoryStoreState,
  engine: NeuroEngine,
  status = "active",
  projectId: string | null = PROJECT,
): void {
  state.browserSessions.push({
    id: `${engine}-${status}-${state.browserSessions.length}`,
    purpose: "neuro",
    engine,
    projectId,
    profilePath: `C:/profiles/${engine}`,
    status,
    lastSuccessAt: null,
    lastError: null,
    volumeEncrypted: true,
    createdAt: NOW,
  });
}

interface FakeTransport extends NeuroTransport {
  calls: NeuroProbeInput[];
}

function probeTransport(results: Partial<Record<NeuroEngine, NeuroProbeResult>>): FakeTransport {
  const calls: NeuroProbeInput[] = [];
  return {
    id: "fake",
    calls,
    ask: () => Promise.reject(new Error("ask не должен вызываться health-check-ом")),
    async probe(input) {
      calls.push(input);
      return results[input.engine] ?? { ok: true, finalUrl: "https://engine.test/" };
    },
  };
}

function reportOf(state: MemoryStoreState, runId: string): NeuroSessionHealthReport {
  return state.manifests.get(runId)?.neuroSessionHealth as NeuroSessionHealthReport;
}

describe("neuro_session_health handler (F-T2-19)", () => {
  it("обновляет статус только по фактическому ответу движка", async () => {
    const store = createMemoryStore();
    const { state } = store;
    seedSession(state, "yandex", "unknown");
    seedSession(state, "google", "active");
    seedSession(state, "perplexity", "active");
    seedSession(state, "deepseek", "active");

    const transport = probeTransport({
      yandex: { ok: true, finalUrl: "https://ya.ru/" },
      google: { ok: false, status: "login_required", reason: "просит вход" },
      perplexity: { ok: false, status: "captcha", reason: "капча" },
      deepseek: { ok: false, status: "unavailable", reason: "сбой браузера" },
    });

    const { ctx, job } = createTestContext({
      kind: "neuro_session_health",
      lane: "browser",
      payload: { projectId: PROJECT },
    });

    const result = await createNeuroSessionHealthHandler(store.store, {
      transport,
      now: () => NOW,
    }).handle(ctx);

    expect(transport.calls).toHaveLength(4);
    expect(transport.calls.every((call) => call.timeoutMs > 0)).toBe(true);

    const byEngine = new Map(state.browserSessions.map((session) => [session.engine, session]));
    expect(byEngine.get("yandex")?.status).toBe("active");
    expect(byEngine.get("yandex")?.lastSuccessAt).toBeInstanceOf(Date);
    expect(byEngine.get("google")?.status).toBe("login_required");
    expect(byEngine.get("google")?.lastError).toBe("просит вход");
    expect(byEngine.get("perplexity")?.status).toBe("captcha");
    // `unavailable` — отказ транспорта, а не доказанный выход из аккаунта.
    expect(byEngine.get("deepseek")?.status).toBe("active");

    const report = reportOf(state, job.runId);
    expect(report).toMatchObject({ projectId: PROJECT, checked: 4, ok: 1 });
    expect(report.entries.find((entry) => entry.engine === "deepseek")).toMatchObject({
      before: "active",
      after: "active",
      outcome: "unavailable",
    });
    expect(report.notes.join(" ")).toMatch(/статусы изменены/);
    expect(report.notes.join(" ")).toMatch(/статус сессии не менялся/);
    expect((result as { completeness?: number }).completeness).toBe(0.25);
  });

  it("без браузерного транспорта статусы не меняются", async () => {
    const store = createMemoryStore();
    const { state } = store;
    seedSession(state, "yandex", "active");

    const { ctx, job } = createTestContext({
      kind: "neuro_session_health",
      lane: "browser",
      payload: { projectId: PROJECT },
    });

    await createNeuroSessionHealthHandler(store.store, {
      transport: {
        id: "unavailable",
        ask: () => Promise.resolve({ ok: false, status: "unavailable", reason: "нет playwright" }),
        probe: () => Promise.resolve({ ok: false, status: "unavailable", reason: "нет playwright" }),
      },
      now: () => NOW,
    }).handle(ctx);

    expect(state.browserSessions[0]?.status).toBe("active");
    const report = reportOf(state, job.runId);
    expect(report.checked).toBe(0);
    expect(report.entries[0]).toMatchObject({ outcome: "unavailable", before: "active", after: "active" });
    expect(report.notes.join(" ")).toMatch(/статусы сессий не менялись/);
  });

  it("транспорт без probe и пустой список сессий — честные пометки", async () => {
    const store = createMemoryStore();
    const { state } = store;
    seedSession(state, "yandex", "active");

    const { ctx, job } = createTestContext({
      kind: "neuro_session_health",
      lane: "browser",
      payload: { projectId: PROJECT },
    });

    await createNeuroSessionHealthHandler(store.store, {
      transport: {
        id: "legacy",
        ask: () => Promise.reject(new Error("не используется")),
      },
      now: () => NOW,
    }).handle(ctx);

    expect(state.browserSessions[0]?.status).toBe("active");
    const report = reportOf(state, job.runId);
    expect(report.checked).toBe(0);
    expect(report.entries[0]?.outcome).toBe("skipped");
    expect(report.notes.join(" ")).toMatch(/не умеет проверять сессии/);

    const empty = createMemoryStore();
    const other = createTestContext({
      kind: "neuro_session_health",
      lane: "browser",
      payload: { projectId: PROJECT },
    });
    await createNeuroSessionHealthHandler(empty.store, {
      transport: probeTransport({}),
      now: () => NOW,
    }).handle(other.ctx);
    expect(reportOf(empty.state, other.job.runId).notes.join(" ")).toMatch(/нейро-сессий нет/);
  });

  it("service-lane не открывает профили: engine_unavailable", async () => {
    const store = createMemoryStore();
    const { ctx } = createTestContext({
      kind: "neuro_session_health",
      lane: "service",
      payload: { projectId: PROJECT },
    });

    await expect(
      createNeuroSessionHealthHandler(store.store, {
        transport: probeTransport({}),
        now: () => NOW,
      }).handle(ctx),
    ).rejects.toMatchObject({ code: "engine_unavailable" });
  });
});
