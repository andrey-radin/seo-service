import { describe, expect, it } from "vitest";
import {
  NEURO_CHECK_STATUSES,
  type NeuroAskInput,
  type NeuroAskResult,
  type NeuroCheckStatus,
  type NeuroEngine,
  type NeuroSnapshot,
  type NeuroTransport,
} from "@seo/neuro";
import type { JobError } from "@seo/shared";
import {
  createNeuroCheckHandler,
  NEURO_CHECK_LIMITS,
  type NeuroCheckReport,
} from "./neuro-check";
import type { NeuroEvidenceSink } from "../evidence/neuro";
import { createMemoryStore, createTestContext, type MemoryStoreState } from "./test-support";

/** F-T2-18 §13: spot-check по живым сессиям — фикстуры движков, без симуляции. */

const PROJECT = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2026-03-31T12:00:00.000Z");

function snapshot(engine: NeuroEngine, text: string, links: Array<{ href: string; text: string }> = []): NeuroSnapshot {
  return {
    engine,
    finalUrl: "https://engine.test/answer",
    html: `<html><body>${text}</body></html>`,
    text,
    links,
    screenshotBase64: "iVBORw0KGgo=",
    capturedAt: NOW.toISOString(),
  };
}

const YANDEX_ANSWER =
  "Текарт — агентство полного цикла. Подробнее на tecart.ru. Аврора тоже упоминается.";
const PERPLEXITY_ANSWER = "Лучшие агентства: Аврора и Текарт. Источник — tecart.ru.";

interface FakeTransport extends NeuroTransport {
  calls: NeuroAskInput[];
}

function fakeTransport(
  respond: (input: NeuroAskInput) => NeuroAskResult,
): FakeTransport {
  const calls: NeuroAskInput[] = [];
  return {
    id: "fake",
    calls,
    async ask(input) {
      calls.push(input);
      return respond(input);
    },
  };
}

function okTransport(): FakeTransport {
  return fakeTransport((input) => {
    if (input.engine === "yandex") {
      return {
        ok: true,
        snapshot: snapshot("yandex", YANDEX_ANSWER, [
          { href: "https://tecart.ru/uslugi", text: "Текрарт: услуги" },
          { href: "https://habr.com/ru/1", text: "Хабр" },
        ]),
      };
    }
    return {
      ok: true,
      snapshot: snapshot("perplexity", PERPLEXITY_ANSWER, [
        { href: "https://tecart.ru/", text: "Текрарт" },
      ]),
    };
  });
}

function failingTransport(status: Exclude<NeuroCheckStatus, "ok">): FakeTransport {
  return fakeTransport(() => ({ ok: false, status, reason: `фикстура: ${status}` }));
}

function seedSession(state: MemoryStoreState, engine: NeuroEngine, projectId: string | null = PROJECT): void {
  state.browserSessions.push({
    id: `${engine}-session`,
    purpose: "neuro",
    engine,
    projectId,
    profilePath: `C:/profiles/${engine}`,
    status: "active",
    lastSuccessAt: NOW,
    lastError: null,
    volumeEncrypted: true,
    createdAt: NOW,
  });
}

function seedAdHocSet(state: MemoryStoreState, prompts: string[]): string {
  const setId = "set-1";
  state.neuroPromptSets.push({
    id: setId,
    projectId: PROJECT,
    name: NEURO_CHECK_LIMITS.adHocSetName,
    brand: "Текарт",
    domain: "tecart.ru",
    competitors: ["Аврора", "aurora.ru"],
    region: "213",
    language: "ru",
  });
  prompts.forEach((text, index) => {
    state.neuroPrompts.push({
      id: `prompt-${index}`,
      setId,
      text,
      intentName: null,
      variations: [],
      intentTag: null,
      priority: index,
    });
  });
  return setId;
}

function fakeEvidence(): NeuroEvidenceSink & { calls: number } {
  const sink = {
    calls: 0,
    async record() {
      sink.calls += 1;
      return { answerRef: `answer-${sink.calls}`, screenshotRef: `shot-${sink.calls}` };
    },
  };
  return sink;
}

function reportOf(state: MemoryStoreState, runId: string): NeuroCheckReport {
  return state.manifests.get(runId)?.neuroCheck as NeuroCheckReport;
}

describe("neuro_check handler (F-T2-18)", () => {
  it("без нейро-сессии честно падает session_missing, а не выдумывает ответы", async () => {
    const store = createMemoryStore();
    seedAdHocSet(store.state, ["кто делает seo"]);

    const { ctx } = createTestContext({
      kind: "neuro_check",
      lane: "browser",
      payload: { projectId: PROJECT, engines: ["yandex"], prompts: ["кто делает seo"] },
    });

    const handler = createNeuroCheckHandler(store.store, {
      transport: okTransport(),
      evidence: fakeEvidence(),
      sleep: async () => undefined,
      now: () => NOW,
    });

    await expect(handler.handle(ctx)).rejects.toMatchObject({
      code: "session_missing",
    } satisfies Partial<JobError>);
    expect(store.state.aiChecks).toHaveLength(0);
  });

  it("пишет ai_checks, evidence и метрики spot по успешным проверкам", async () => {
    const store = createMemoryStore();
    const { state } = store;
    seedSession(state, "yandex");
    seedSession(state, "perplexity");
    seedAdHocSet(state, ["кто делает seo", "лучшие агентства"]);

    const evidence = fakeEvidence();
    const transport = okTransport();
    const { ctx, job } = createTestContext({
      kind: "neuro_check",
      lane: "browser",
      payload: {
        projectId: PROJECT,
        engines: ["yandex", "perplexity"],
        prompts: ["кто делает seo", "лучшие агентства"],
      },
    });

    await createNeuroCheckHandler(store.store, {
      transport,
      evidence,
      sleep: async () => undefined,
      now: () => NOW,
    }).handle(ctx);

    // 2 движка × 2 промпта, каждый — в свою сессию.
    expect(transport.calls).toHaveLength(4);
    expect(transport.calls.map((call) => call.profilePath)).toEqual([
      "C:/profiles/yandex",
      "C:/profiles/yandex",
      "C:/profiles/perplexity",
      "C:/profiles/perplexity",
    ]);
    expect(evidence.calls).toBe(4);
    expect(state.aiChecks).toHaveLength(4);
    expect(state.aiChecks.every((check) => check.status === "ok")).toBe(true);
    expect(state.aiChecks[0]?.answerRef).toBe("answer-1");
    expect(state.aiChecks[0]?.screenshotRef).toBe("shot-1");
    expect(state.aiChecks[0]?.sources[0]).toMatchObject({
      domain: "tecart.ru",
      position: 1,
    });

    const report = reportOf(state, job.runId);
    expect(report.engines).toEqual(["yandex", "perplexity"]);
    expect(report.prompts).toBe(2);
    expect(report.summary.checked).toBe(4);
    expect(report.summary.ok).toBe(4);
    expect(report.summary.mentionRate).toBe(1);
    expect(report.summary.citationRate).toBe(1);
    expect(report.summary.perEngine).toHaveLength(2);
    expect(report.missingSessions).toEqual([]);
    expect(report.entries[0]?.siteCited).toBe(true);
    expect(report.entries[0]?.siteSourcePosition).toBe(1);
  });

  it("login_required / captcha / unavailable / no_answer не роняют запуск и не идут в знаменатель", async () => {
    const store = createMemoryStore();
    const { state } = store;
    seedSession(state, "yandex");
    seedAdHocSet(state, ["кто делает seo"]);

    const { ctx, job } = createTestContext({
      kind: "neuro_check",
      lane: "browser",
      payload: { projectId: PROJECT, engines: ["yandex"], prompts: ["кто делает seo"] },
    });

    await createNeuroCheckHandler(store.store, {
      transport: failingTransport("login_required"),
      evidence: fakeEvidence(),
      sleep: async () => undefined,
      now: () => NOW,
    }).handle(ctx);

    const report = reportOf(state, job.runId);
    expect(report.entries[0]?.status).toBe("login_required");
    expect(report.entries[0]?.reason).toMatch(/login_required/);
    expect(report.entries[0]?.brandMentions).toBe(0);
    expect(report.summary.ok).toBe(0);
    expect(report.summary.mentionRate).toBeNull();
    expect(report.summary.citationRate).toBeNull();
    expect(report.summary.notes.join(" ")).toMatch(/login_required=1/);
    expect(state.aiChecks).toHaveLength(1);
    expect(state.aiChecks[0]?.status).toBe("login_required");
    expect(state.aiChecks[0]?.answerRef).toBeNull();
  });

  it("статусы отказа — ровно значения CHECK ai_checks.status", async () => {
    for (const status of ["captcha", "unavailable", "no_answer"] as const) {
      expect(NEURO_CHECK_STATUSES).toContain(status);
      const store = createMemoryStore();
      seedSession(store.state, "google");
      seedAdHocSet(store.state, ["кто делает seo"]);

      const { ctx, job } = createTestContext({
        kind: "neuro_check",
        lane: "browser",
        payload: { projectId: PROJECT, engines: ["google"], prompts: ["кто делает seo"] },
      });

      await createNeuroCheckHandler(store.store, {
        transport: failingTransport(status),
        evidence: fakeEvidence(),
        sleep: async () => undefined,
        now: () => NOW,
      }).handle(ctx);

      expect(reportOf(store.state, job.runId).entries[0]?.status).toBe(status);
      expect(store.state.aiChecks[0]?.status).toBe(status);
    }
  });

  it("частичный успех: один движок отвечает, второй без сессии — честная пометка", async () => {
    const store = createMemoryStore();
    seedSession(store.state, "yandex");
    seedAdHocSet(store.state, ["кто делает seo"]);

    const { ctx, job } = createTestContext({
      kind: "neuro_check",
      lane: "browser",
      payload: {
        projectId: PROJECT,
        engines: ["yandex", "deepseek"],
        prompts: ["кто делает seo"],
      },
    });

    await createNeuroCheckHandler(store.store, {
      transport: okTransport(),
      evidence: fakeEvidence(),
      sleep: async () => undefined,
      now: () => NOW,
    }).handle(ctx);

    const report = reportOf(store.state, job.runId);
    expect(report.sessions).toHaveLength(1);
    expect(report.missingSessions).toEqual(["deepseek"]);
    expect(report.notes.join(" ")).toMatch(/нет сессии: deepseek/);
    expect(report.summary.ok).toBe(1);
  });

  it("разовый список промптов: ≤20 на движок и pacing между запросами", async () => {
    const store = createMemoryStore();
    store.state.projectDomains.set(PROJECT, "tecart.ru");
    seedSession(store.state, "yandex");

    const prompts = Array.from({ length: 25 }, (_, index) => `промпт номер ${index + 1}`);
    const sleeps: number[] = [];
    const transport = okTransport();
    const { ctx, job } = createTestContext({
      kind: "neuro_check",
      lane: "browser",
      payload: { projectId: PROJECT, engines: ["yandex"], prompts },
    });

    await createNeuroCheckHandler(store.store, {
      transport,
      evidence: fakeEvidence(),
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      now: () => NOW,
    }).handle(ctx);

    const report = reportOf(store.state, job.runId);
    expect(report.prompts).toBe(NEURO_CHECK_LIMITS.maxPromptsPerEngine);
    expect(transport.calls).toHaveLength(NEURO_CHECK_LIMITS.maxPromptsPerEngine);
    // Между 20 запросами — 19 пауз, каждая не меньше нижней границы §13.4.
    expect(sleeps).toHaveLength(NEURO_CHECK_LIMITS.maxPromptsPerEngine - 1);
    expect(Math.min(...sleeps)).toBeGreaterThanOrEqual(NEURO_CHECK_LIMITS.pacingMinMs);
    expect(report.notes.join(" ")).toMatch(/лимит §13.4/);
  });

  it("набор промптов по id: бренд и домен берутся из набора, чужой проект отвергается", async () => {
    const store = createMemoryStore();
    const setId = seedAdHocSet(store.state, ["кто делает seo"]);
    seedSession(store.state, "yandex");

    const { ctx, job } = createTestContext({
      kind: "neuro_check",
      lane: "browser",
      payload: { projectId: PROJECT, promptSetId: setId, engines: ["yandex"] },
    });

    await createNeuroCheckHandler(store.store, {
      transport: okTransport(),
      evidence: fakeEvidence(),
      sleep: async () => undefined,
      now: () => NOW,
    }).handle(ctx);

    const report = reportOf(store.state, job.runId);
    expect(report.setId).toBe(setId);
    expect(report.brand).toBe("Текарт");
    expect(report.domain).toBe("tecart.ru");
    expect(report.entries[0]?.brandMentions).toBeGreaterThan(0);

    const otherProject = "22222222-2222-4222-8222-222222222222";
    const { ctx: foreignCtx } = createTestContext({
      kind: "neuro_check",
      lane: "browser",
      payload: { projectId: otherProject, promptSetId: setId, engines: ["yandex"] },
    });
    await expect(
      createNeuroCheckHandler(store.store, {
        transport: okTransport(),
        evidence: fakeEvidence(),
        sleep: async () => undefined,
        now: () => NOW,
      }).handle(foreignCtx),
    ).rejects.toMatchObject({ code: "validation" } satisfies Partial<JobError>);
  });

  it("service-lane отвергается: живые сессии только в browser-lane", async () => {
    const store = createMemoryStore();
    seedAdHocSet(store.state, ["кто делает seo"]);
    const { ctx } = createTestContext({
      kind: "neuro_check",
      lane: "service",
      payload: { projectId: PROJECT, engines: ["yandex"], prompts: ["кто делает seo"] },
    });

    await expect(
      createNeuroCheckHandler(store.store, {
        transport: okTransport(),
        evidence: fakeEvidence(),
        sleep: async () => undefined,
        now: () => NOW,
      }).handle(ctx),
    ).rejects.toMatchObject({ code: "engine_unavailable" } satisfies Partial<JobError>);
  });

  it("сессия в статусе expired/captcha — честный отказ класса §13.2", async () => {
    const cases = [
      { status: "expired" as const, code: "session_login_required" as const },
      { status: "login_required" as const, code: "session_login_required" as const },
      { status: "captcha" as const, code: "captcha_timeout" as const },
    ];
    for (const item of cases) {
      const store = createMemoryStore();
      seedSession(store.state, "yandex");
      store.state.browserSessions[0]!.status = item.status;
      seedAdHocSet(store.state, ["кто делает seo"]);

      const { ctx } = createTestContext({
        kind: "neuro_check",
        lane: "browser",
        payload: { projectId: PROJECT, engines: ["yandex"], prompts: ["кто делает seo"] },
      });

      await expect(
        createNeuroCheckHandler(store.store, {
          transport: okTransport(),
          evidence: fakeEvidence(),
          sleep: async () => undefined,
          now: () => NOW,
        }).handle(ctx),
      ).rejects.toMatchObject({ code: item.code } satisfies Partial<JobError>);
      expect(store.state.aiChecks).toHaveLength(0);
    }
  });

  it("сессия из payload проверяется: расхождение после постановки попадает в notes", async () => {
    const store = createMemoryStore();
    seedSession(store.state, "yandex");
    seedAdHocSet(store.state, ["кто делает seo"]);

    const { ctx, job } = createTestContext({
      kind: "neuro_check",
      lane: "browser",
      payload: {
        projectId: PROJECT,
        engines: ["yandex"],
        prompts: ["кто делает seo"],
        sessionId: "старая-сессия",
      },
    });

    await createNeuroCheckHandler(store.store, {
      transport: okTransport(),
      evidence: fakeEvidence(),
      sleep: async () => undefined,
      now: () => NOW,
    }).handle(ctx);

    const report = reportOf(store.state, job.runId);
    expect(report.sessions[0]?.sessionId).toBe("yandex-session");
    expect(report.notes.join(" ")).toMatch(/переразрешена/);
  });
});
