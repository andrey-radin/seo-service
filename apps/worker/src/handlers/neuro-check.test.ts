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
import type { LlmCompletion, LlmProvider } from "@seo/llm";
import {
  createCitationQualityLlm,
  createNeuroCheckHandler,
  NEURO_CHECK_LIMITS,
  type CitationQualityLlm,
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
  "SEO-center — агентство полного цикла. Подробнее на SEO-center. Аврора тоже упоминается.";
const PERPLEXITY_ANSWER = "Лучшие агентства: Аврора и SEO-center. Источник — SEO-center.";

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
          { href: "https://SEO-center/uslugi", text: "SEO-center: услуги" },
          { href: "https://habr.com/ru/1", text: "Хабр" },
        ]),
      };
    }
    return {
      ok: true,
      snapshot: snapshot("perplexity", PERPLEXITY_ANSWER, [
        { href: "https://SEO-center/", text: "SEO-center" },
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
    brand: "SEO-center",
    domain: "SEO-center",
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
      status: "active",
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
  const items = state.manifestItems.get(runId)?.get("neuroChecks") as
    | NeuroCheckReport[]
    | undefined;
  const last = items?.[items.length - 1];
  if (last !== undefined) return last;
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

  it("пауза промпта и срез offset/limit: проверяются только выбранные активные", async () => {
    const store = createMemoryStore();
    const { state } = store;
    seedSession(state, "yandex");
    const setId = seedAdHocSet(state, ["первый", "второй", "третий"]);
    state.neuroPrompts.find((prompt) => prompt.text === "второй")!.status = "paused";
    const transport = okTransport();
    const { ctx } = createTestContext({
      kind: "neuro_check",
      lane: "browser",
      payload: {
        projectId: PROJECT,
        engines: ["yandex"],
        promptSetId: setId,
        promptOffset: 0,
        promptLimit: 2,
      },
    });

    await createNeuroCheckHandler(store.store, {
      transport,
      evidence: fakeEvidence(),
      sleep: async () => undefined,
      now: () => NOW,
    }).handle(ctx);

    // Активные: первый, третий → срез [0,2) их и берёт; второй на паузе.
    expect(transport.calls.map((call) => call.prompt)).toEqual(["первый", "третий"]);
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
    // Трассировка: каждая проверка помнит запуск и номер повтора.
    expect(state.aiChecks.every((check) => check.runId === job.runId && check.repeat === 1)).toBe(true);
    expect(state.aiChecks[0]?.answerRef).toBe("answer-1");
    expect(state.aiChecks[0]?.screenshotRef).toBe("shot-1");
    expect(state.aiChecks[0]?.sources[0]).toMatchObject({
      domain: "seo-center",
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
    store.state.projectDomains.set(PROJECT, "SEO-center");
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
    expect(report.notes.join(" ")).toMatch(/срез 0\.\.20/);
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
    expect(report.brand).toBe("SEO-center");
    expect(report.domain).toBe("SEO-center");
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

  it("repeats: каждый промпт задаётся серией, попытки — отдельные проверки", async () => {
    const store = createMemoryStore();
    seedSession(store.state, "yandex");
    seedAdHocSet(store.state, ["кто делает seo", "лучшие агентства"]);

    const sleeps: number[] = [];
    const transport = okTransport();
    const { ctx, job } = createTestContext({
      kind: "neuro_check",
      lane: "browser",
      payload: {
        projectId: PROJECT,
        engines: ["yandex"],
        prompts: ["кто делает seo", "лучшие агентства"],
        repeats: 3,
      },
    });

    await createNeuroCheckHandler(store.store, {
      transport,
      evidence: fakeEvidence(),
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      now: () => NOW,
    }).handle(ctx);

    // 2 промпта × 3 повтора = 6 попыток, каждая — своя ai_check.
    expect(transport.calls).toHaveLength(6);
    expect(store.state.aiChecks).toHaveLength(6);
    // Пейсинг между ЛЮБЫМИ попытками: 6 попыток → 5 пауз.
    expect(sleeps).toHaveLength(5);

    const report = reportOf(store.state, job.runId);
    expect(report.repeats).toBe(3);
    expect(report.prompts).toBe(2);
    expect(report.limits.maxRepeatsPerRun).toBe(25);
    expect(report.entries.map((entry) => entry.repeat)).toEqual([1, 2, 3, 1, 2, 3]);
    expect(report.notes.join(" ")).toMatch(/задан 3 раз/);
    expect(report.notes.join(" ")).toMatch(/повторов на промпт 3 < 25/);
    // Сводка видит все 6 ok-проверок как серию.
    expect(report.summary.ok).toBe(6);
    expect(report.summary.mentionRateCi).not.toBeNull();
  });

  it("repeats: мусор и переполнение клампятся в [1, 25]", async () => {
    const store = createMemoryStore();
    seedSession(store.state, "yandex");
    seedAdHocSet(store.state, ["кто делает seo"]);

    const transport = okTransport();
    const { ctx } = createTestContext({
      kind: "neuro_check",
      lane: "browser",
      payload: {
        projectId: PROJECT,
        engines: ["yandex"],
        prompts: ["кто делает seo"],
        repeats: "много",
      },
    });
    await createNeuroCheckHandler(store.store, {
      transport,
      evidence: fakeEvidence(),
      sleep: async () => undefined,
      now: () => NOW,
    }).handle(ctx);
    expect(transport.calls).toHaveLength(1);
  });
});


/**
 * Патч v3.8.1 §2: LLM-уровень качества цитирования. Эвристика бесплатна и
 * детерминирована; LLM подключается только когда она не смогла определить
 * качество (passing_mention/unknown), в пределах квоты на run.
 */

const PASSING_MENTION_TEXT =
  "SEO-center — агентство полного цикла, подробности на сайте SEO-center и в блоге.";

function passingMentionTransport(): FakeTransport {
  return fakeTransport((input) => ({
    ok: true,
    snapshot: snapshot(input.engine, PASSING_MENTION_TEXT, [
      { href: "https://habr.com/ru/2", text: "Хабр" },
    ]),
  }));
}

function citationLlmStub(
  scores: readonly (1 | 2 | 3 | 4 | null)[],
): CitationQualityLlm & { inputs: Array<{ answerText: string; url: string }> } {
  const queue = [...scores];
  const inputs: Array<{ answerText: string; url: string }> = [];
  return {
    inputs,
    async assess(input) {
      inputs.push(input);
      const score = queue.shift() ?? null;
      return score === null ? null : { score, sentiment: null };
    },
  };
}

describe("neuro_check: LLM-уровень citation quality (патч v3.8.1 §2)", () => {
  it("эвристика passing_mention уточняется LLM-оценкой", async () => {
    const store = createMemoryStore();
    seedSession(store.state, "yandex");
    seedAdHocSet(store.state, ["кто делает seo"]);
    const llm = citationLlmStub([4]);

    const { ctx, job } = createTestContext({
      kind: "neuro_check",
      lane: "browser",
      payload: { projectId: PROJECT, engines: ["yandex"], prompts: ["кто делает seo"] },
    });
    await createNeuroCheckHandler(store.store, {
      transport: passingMentionTransport(),
      evidence: fakeEvidence(),
      sleep: async () => undefined,
      now: () => NOW,
      citationLlm: llm,
    }).handle(ctx);

    const report = reportOf(store.state, job.runId);
    expect(report.entries[0]?.citationQuality).toBe("negative");
    expect(store.state.aiChecks[0]?.citationQuality).toBe("negative");
    expect(llm.inputs).toHaveLength(1);
    expect(llm.inputs[0]?.url).toContain("SEO-center");
    expect(report.notes.join(" ")).toMatch(/уточнено LLM/);
  });

  it("эвристика primary_source не тратит LLM-вызовы", async () => {
    const store = createMemoryStore();
    seedSession(store.state, "yandex");
    seedAdHocSet(store.state, ["кто делает seo"]);
    const llm = citationLlmStub([1]);

    const { ctx, job } = createTestContext({
      kind: "neuro_check",
      lane: "browser",
      payload: { projectId: PROJECT, engines: ["yandex"], prompts: ["кто делает seo"] },
    });
    await createNeuroCheckHandler(store.store, {
      transport: okTransport(),
      evidence: fakeEvidence(),
      sleep: async () => undefined,
      now: () => NOW,
      citationLlm: llm,
    }).handle(ctx);

    const report = reportOf(store.state, job.runId);
    expect(report.entries[0]?.citationQuality).toBe("primary_source");
    expect(llm.inputs).toHaveLength(0);
  });

  it("квота исчерпана: хвост проверок остаётся на эвристике, note честный", async () => {
    const store = createMemoryStore();
    seedSession(store.state, "yandex");
    seedAdHocSet(store.state, ["промпт один", "промпт два", "промпт три"]);
    const llm = citationLlmStub([4, 2, 3]);

    const { ctx, job } = createTestContext({
      kind: "neuro_check",
      lane: "browser",
      payload: {
        projectId: PROJECT,
        engines: ["yandex"],
        prompts: ["промпт один", "промпт два", "промпт три"],
      },
    });
    await createNeuroCheckHandler(store.store, {
      transport: passingMentionTransport(),
      evidence: fakeEvidence(),
      sleep: async () => undefined,
      now: () => NOW,
      citationLlm: llm,
      citationLlmQuota: 1,
    }).handle(ctx);

    const report = reportOf(store.state, job.runId);
    expect(llm.inputs).toHaveLength(1);
    expect(report.entries[0]?.citationQuality).toBe("negative");
    expect(report.entries[1]?.citationQuality).toBe("passing_mention");
    expect(report.entries[2]?.citationQuality).toBe("passing_mention");
    expect(report.notes.join(" ")).toMatch(/квота LLM-оценок.*исчерпана: 2/);
    expect(report.limits.citationLlmQuota).toBe(1);
  });

  it("LLM недоступен (null) — остаётся эвристика, run не падает", async () => {
    const store = createMemoryStore();
    seedSession(store.state, "yandex");
    seedAdHocSet(store.state, ["кто делает seo"]);
    const llm = citationLlmStub([null]);

    const { ctx, job } = createTestContext({
      kind: "neuro_check",
      lane: "browser",
      payload: { projectId: PROJECT, engines: ["yandex"], prompts: ["кто делает seo"] },
    });
    await createNeuroCheckHandler(store.store, {
      transport: passingMentionTransport(),
      evidence: fakeEvidence(),
      sleep: async () => undefined,
      now: () => NOW,
      citationLlm: llm,
    }).handle(ctx);

    const report = reportOf(store.state, job.runId);
    expect(report.entries[0]?.citationQuality).toBe("passing_mention");
    expect(report.notes.join(" ")).not.toMatch(/уточнено LLM/);
  });
});

describe("createCitationQualityLlm (прод-адаптер)", () => {
  const completion: LlmCompletion = {
    text: '{"score":2}',
    model: "test-model",
    usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
    costUsd: 0,
    finishReason: "stop",
  };

  function fakeProvider(
    structured: (input: { taskKind: string; options?: { model?: string } }) => unknown,
  ): LlmProvider & { calls: number } {
    const provider: LlmProvider & { calls: number } = {
      calls: 0,
      name: "fake",
      listModels: async () => [],
      complete: async () => {
        throw new Error("complete не используется адаптером");
      },
      completeStructured: (async (input: { taskKind: string; options?: { model?: string } }) => {
        provider.calls += 1;
        return await structured(input);
      }) as LlmProvider["completeStructured"],
    };
    return provider;
  }

  it("успешный structured-ответ маппится в score 1..4", async () => {
    const provider = fakeProvider(() => ({ value: { score: 2 }, completion, retries: 0 }));
    const llm = createCitationQualityLlm(provider, "run-1");
    const assessment = await llm.assess({ answerText: "ответ", url: "https://SEO-center/" });
    expect(assessment?.score).toBe(2);
    expect(provider.calls).toBe(1);
  });

  it("taskKind citation_quality уходит в провайдер", async () => {
    let seenTask = "";
    const provider = fakeProvider((input) => {
      seenTask = input.taskKind;
      return { value: { score: 1 }, completion, retries: 0 };
    });
    const llm = createCitationQualityLlm(provider, "run-1");
    await llm.assess({ answerText: "ответ", url: "https://SEO-center/" });
    expect(seenTask).toBe("citation_quality");
  });

  it("resolveModel подставляет модель из политики workspace", async () => {
    let seenModel: string | undefined;
    const provider = fakeProvider((input) => {
      seenModel = input.options?.model;
      return { value: { score: 3 }, completion, retries: 0 };
    });
    const llm = createCitationQualityLlm(provider, "run-1", async () => "policy-model");
    const assessment = await llm.assess({ answerText: "ответ", url: "https://SEO-center/" });
    expect(assessment?.score).toBe(3);
    expect(seenModel).toBe("policy-model");
  });

  it("политика запретила модель (null) — провайдер не вызывается", async () => {
    const provider = fakeProvider(() => ({ value: { score: 1 }, completion, retries: 0 }));
    const llm = createCitationQualityLlm(provider, "run-1", async () => null);
    expect(await llm.assess({ answerText: "ответ", url: "https://SEO-center/" })).toBeNull();
    expect(provider.calls).toBe(0);
  });

  it("ошибка провайдера → null, эвристика остаётся (§9.6)", async () => {
    const provider = fakeProvider(() => {
      throw new Error("provider down");
    });
    const llm = createCitationQualityLlm(provider, "run-1");
    expect(await llm.assess({ answerText: "ответ", url: "https://SEO-center/" })).toBeNull();
  });

  it("neuro-sentiment: sentiment/aspects маппятся из structured-ответа", async () => {
    const provider = fakeProvider(() => ({
      value: {
        score: 2,
        sentiment: "mixed",
        sentiment_score: 0.2,
        aspects: {
          price: { sentiment: "negative", note: "дорого" },
          unknown_key: { sentiment: "positive" },
          quality: { sentiment: "bogus" },
        },
      },
      completion,
      retries: 0,
    }));
    const llm = createCitationQualityLlm(provider, "run-1");
    const assessment = await llm.assess({ answerText: "ответ", url: "https://SEO-center/" });
    expect(assessment?.score).toBe(2);
    expect(assessment?.sentiment?.sentiment).toBe("mixed");
    expect(assessment?.sentiment?.score).toBe(0.2);
    expect(assessment?.sentiment?.aspects.price).toEqual({
      sentiment: "negative",
      note: "дорого",
    });
    // Неизвестный ключ и невалидная тональность отбрасываются.
    const aspects = assessment?.sentiment?.aspects as Record<string, unknown>;
    expect(aspects.unknown_key).toBeUndefined();
    expect(aspects.quality).toBeUndefined();
  });

  it("neuro-sentiment: sentiment=null в ответе → sentiment null", async () => {
    const provider = fakeProvider(() => ({
      value: { score: 3, sentiment: null, sentiment_score: null, aspects: null },
      completion,
      retries: 0,
    }));
    const llm = createCitationQualityLlm(provider, "run-1");
    const assessment = await llm.assess({ answerText: "ответ", url: "https://SEO-center/" });
    expect(assessment?.score).toBe(3);
    expect(assessment?.sentiment).toBeNull();
  });
});
