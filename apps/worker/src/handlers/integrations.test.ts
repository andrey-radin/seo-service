import { describe, expect, it } from "vitest";
import type { FetchLike } from "@seo/integrations";
import { createIntegrationsHandler, type IntegrationsReport, type TrafficSyncReport } from "./integrations";
import { createMemoryStore, createTestContext, seedPage } from "./test-support";

/** F-T2-14: шаг `integrations` — PSI и Вебмастер без симуляции данных. */

function reportOf(manifests: Map<string, Record<string, unknown>>, runId: string): IntegrationsReport {
  return manifests.get(runId)?.integrations as IntegrationsReport;
}

describe("createIntegrationsHandler", () => {
  it("без ключей честно пишет отказ PSI и Вебмастера", async () => {
    const { store, state } = createMemoryStore();
    seedPage(state, { url: "https://site.test/" });

    const { ctx, job } = createTestContext({ kind: "integration_sync", payload: {} });
    const result = await createIntegrationsHandler(store).handle(ctx);

    expect(result?.completeness).toBe(1);
    const report = reportOf(state.manifests, job.runId);
    expect(report.url).toBe("https://site.test/");
    expect(report.psi.ok).toBe(false);
    expect(report.yandex.ok).toBe(false);
    expect(report.notes.some((note) => note.includes("PSI"))).toBe(true);
    expect(report.notes.some((note) => note.includes("Вебмастер"))).toBe(true);
  });

  it("с ключом PSI забирает реальные метрики, Вебмастер остаётся недоступным", async () => {
    const { store, state } = createMemoryStore();
    seedPage(state, { url: "https://site.test/" });

    const requested: string[] = [];
    const fetchImpl: FetchLike = async (url) => {
      requested.push(url);
      return {
        ok: true,
        status: 200,
        text: async () => "",
        json: async () => ({
          id: "https://site.test/",
          lighthouseResult: {
            categories: {
              performance: { score: 0.9 },
              seo: { score: 1 },
              accessibility: { score: 0.8 },
              "best-practices": { score: 0.7 },
            },
            audits: { "largest-contentful-paint": { numericValue: 1200 } },
          },
        }),
      };
    };

    const { ctx, job } = createTestContext({
      kind: "integration_sync",
      payload: {},
      env: { GOOGLE_PSI_API_KEY: "test-key" },
    });
    await createIntegrationsHandler(store, { fetchImpl }).handle(ctx);

    expect(requested).toHaveLength(1);
    expect(requested[0]).toContain("pagespeedonline.googleapis.com");

    const report = reportOf(state.manifests, job.runId);
    expect(report.psi.ok).toBe(true);
    const psi = report.psi as { data?: { scores?: { performance?: number | null } } };
    expect(psi.data?.scores?.performance).toBe(90);
    expect(report.yandex.ok).toBe(false);
  });

  it("URL берётся из payload, если он задан явно", async () => {
    const { store, state } = createMemoryStore();
    seedPage(state, { url: "https://site.test/" });

    const { ctx, job } = createTestContext({
      kind: "integration_sync",
      payload: { url: "https://site.test/pricing" },
    });
    await createIntegrationsHandler(store).handle(ctx);

    expect(reportOf(state.manifests, job.runId).url).toBe("https://site.test/pricing");
  });

  it("без краула и без payload.url — validation", async () => {
    const { store } = createMemoryStore();
    const { ctx } = createTestContext({ kind: "integration_sync", payload: {} });
    await expect(createIntegrationsHandler(store).handle(ctx)).rejects.toMatchObject({
      code: "validation",
    });
  });

  it("traffic sync сохраняет визиты и цели Метрики без выдуманных значений", async () => {
    const { store, state } = createMemoryStore();
    const fetchImpl: FetchLike = async (url) => {
      const parsed = new URL(url);
      let json: unknown;
      if (parsed.pathname.includes("/counter/1/goals")) {
        json = { goals: [{ id: 42, name: "Заявка" }] };
      } else if (parsed.searchParams.has("dimensions")) {
        json = { data: [{ dimensions: [{ name: "2026-11-28" }], metrics: [100, 80, 150] }] };
      } else {
        json = { totals: [[5, 5]] };
      }
      return { ok: true, status: 200, text: async () => "", json: async () => json };
    };
    const { ctx, job } = createTestContext({
      kind: "integration_sync",
      payload: { target: "traffic", projectId: "project-1", periodDays: 28 },
      env: { METRIKA_OAUTH_TOKEN: "token", METRIKA_COUNTER_ID: "1" },
    });
    await createIntegrationsHandler(store, { fetchImpl }).handle(ctx);
    const report = state.manifests.get(job.runId)?.trafficSync as TrafficSyncReport;
    expect(report.status).toBe("ok");
    expect(report.goals).toEqual({ totalVisits: 5, byGoal: { Заявка: 5 } });
    expect(state.trafficDaily).toHaveLength(1);
    expect(state.trafficDaily[0]).toMatchObject({ sessions: 100, users: 80 });
  });

  it("browser lane отвергается", async () => {
    const { store, state } = createMemoryStore();
    seedPage(state, { url: "https://site.test/" });
    const { ctx } = createTestContext({
      kind: "integration_sync",
      payload: {},
      lane: "browser",
    });
    await expect(createIntegrationsHandler(store).handle(ctx)).rejects.toMatchObject({
      code: "engine_unavailable",
    });
  });
});
