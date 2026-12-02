import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtempSync } from "node:fs";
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

  it("target=queries (GAP-01): Вебмастер-запросы → keyword_set + webmaster_daily, без URL", async () => {
    const { store, state } = createMemoryStore();
    const fetchImpl: FetchLike = async (url) => {
      const u = String(url);
      let json: unknown = {};
      if (u.endsWith("/user/")) json = { user_id: 42 };
      else if (u.includes("/search-queries/popular")) json = { count: 1, queries: [{ query_id: "q1", query_text: "перепелиное яйцо", indicators: { TOTAL_SHOWS: 100, TOTAL_CLICKS: 5, AVG_SHOW_POSITION: 3, AVG_CLICK_POSITION: 2 } }] };
      else if (u.includes("/search-queries/all/history")) json = { indicators: { TOTAL_SHOWS: [{ date: "2026-11-28T00:00:00.000+03:00", value: 100 }], TOTAL_CLICKS: [{ date: "2026-11-28T00:00:00.000+03:00", value: 5 }], AVG_SHOW_POSITION: [{ date: "2026-11-28T00:00:00.000+03:00", value: 3 }] } };
      return { ok: true, status: 200, text: async () => "", json: async () => json };
    };
    const { ctx, job } = createTestContext({
      kind: "integration_sync",
      payload: { target: "queries", projectId: "project-1", source: "webmaster", periodDays: 28, limit: 10, sortBy: "impressions" },
      env: { YANDEX_WEBMASTER_TOKEN: "token", YANDEX_WEBMASTER_HOST_ID: "https:example.ru:443" },
    });
    const result = await createIntegrationsHandler(store, { fetchImpl }).handle(ctx);
    expect(result?.completeness).toBe(1);
    const report = state.manifests.get(job.runId)?.webmasterQueries as { saved: number; webmasterDailySaved: number; rows: Array<{ query: string; impressions: number }> };
    expect(report.saved).toBe(1);
    expect(report.webmasterDailySaved).toBe(1);
    expect(report.rows[0]).toMatchObject({ query: "перепелиное яйцо", impressions: 100 });
    expect(state.keywordSets.at(-1)).toMatchObject({ source: "webmaster", phrases: ["перепелиное яйцо"] });
    expect(state.webmasterDaily.at(-1)).toMatchObject({ date: "2026-11-28", impressions: 100, clicks: 5 });
  });

  it("target=queries source=both без GSC → partial, Webmaster сохранён", async () => {
    const { store, state } = createMemoryStore();
    const fetchImpl: FetchLike = async (url) => {
      const u = String(url);
      let json: unknown = {};
      if (u.endsWith("/user/")) json = { user_id: 42 };
      else if (u.includes("/search-queries/popular")) json = { count: 1, queries: [{ query_id: "q1", query_text: "x", indicators: { TOTAL_SHOWS: 1, TOTAL_CLICKS: 0 } }] };
      else if (u.includes("/search-queries/all/history")) json = { indicators: {} };
      return { ok: true, status: 200, text: async () => "", json: async () => json };
    };
    const { ctx, job } = createTestContext({
      kind: "integration_sync",
      payload: { target: "queries", projectId: "project-1", source: "both", limit: 10 },
      env: { YANDEX_WEBMASTER_TOKEN: "token", YANDEX_WEBMASTER_HOST_ID: "https:example.ru:443" },
    });
    const result = await createIntegrationsHandler(store, { fetchImpl }).handle(ctx);
    expect(result?.completeness).toBe(1);
    const report = state.manifests.get(job.runId)?.webmasterQueries as { unavailableSources: string[]; saved: number };
    expect(report.unavailableSources).toContain("gsc");
    expect(report.saved).toBe(1);
  });

  it("target=webmaster_region (GAP-04): /pro/regions хоста → bound, без validation", async () => {
    const { store, state } = createMemoryStore();
    state.projectRegions.set("project-1", { wordstatRegion: "213", settingsRegions: [] });
    const fetchImpl: FetchLike = async (url) => {
      const u = String(url);
      if (u.endsWith("/user/")) return { ok: true, status: 200, text: async () => "", json: async () => ({ user_id: 42 }) };
      return {
        ok: true,
        status: 200,
        text: async () => "",
        json: async () => ({ regions: [{ id: 213, name: "Москва и область" }, { id: 1, name: "Санкт-Петербург и область" }] }),
      };
    };
    const { ctx, job } = createTestContext({
      kind: "integration_sync",
      payload: { target: "webmaster_region", projectId: "project-1" },
      env: { YANDEX_WEBMASTER_TOKEN: "token", YANDEX_WEBMASTER_HOST_ID: "https:example.ru:443" },
    });
    const result = await createIntegrationsHandler(store, { fetchImpl }).handle(ctx);
    expect(result?.completeness).toBe(1);
    const report = state.manifests.get(job.runId)?.regionBinding as {
      status: string;
      webmasterRegions: Array<{ id: number; name: string }>;
      configuredRegions: string[];
      endpointsChecked: string[];
    };
    expect(report.status).toBe("bound");
    expect(report.webmasterRegions).toHaveLength(2);
    expect(report.webmasterRegions[0]).toEqual({ id: 213, name: "Москва и область" });
    expect(report.configuredRegions).toEqual(["213"]);
    expect(report.endpointsChecked).toContain("/pro/regions");
  });

  it("target=webmaster_region: /pro/regions без PRO (403) → project_setting из настроек проекта", async () => {
    const { store, state } = createMemoryStore();
    state.projectRegions.set("project-1", { wordstatRegion: null, settingsRegions: ["213", "1"] });
    const fetchImpl: FetchLike = async (url) => {
      const u = String(url);
      if (u.endsWith("/user/")) return { ok: true, status: 200, text: async () => "", json: async () => ({ user_id: 42 }) };
      return { ok: false, status: 403, text: async () => "", json: async () => ({ code: "LIMITS_EXCEEDED", message: "PRO feature limits exceeded" }) };
    };
    const { ctx, job } = createTestContext({
      kind: "integration_sync",
      payload: { target: "webmaster_region", projectId: "project-1" },
      env: { YANDEX_WEBMASTER_TOKEN: "token", YANDEX_WEBMASTER_HOST_ID: "https:example.ru:443" },
    });
    const result = await createIntegrationsHandler(store, { fetchImpl }).handle(ctx);
    expect(result?.completeness).toBe(1);
    const report = state.manifests.get(job.runId)?.regionBinding as { status: string; configuredRegions: string[]; reason: string | null };
    expect(report.status).toBe("project_setting");
    expect(report.configuredRegions).toEqual(["213", "1"]);
    expect(report.reason).toContain("PRO");
  });

  it("target=webmaster_region: нет токена и нет региона в проекте → unbound", async () => {
    const { store, state } = createMemoryStore();
    const { ctx, job } = createTestContext({ kind: "integration_sync", payload: { target: "webmaster_region", projectId: "project-1" } });
    const result = await createIntegrationsHandler(store).handle(ctx);
    expect(result?.completeness).toBe(0);
    const report = state.manifests.get(job.runId)?.regionBinding as { status: string; reason: string | null };
    expect(report.status).toBe("unbound");
    expect(report.reason).toBeTruthy();
  });

  it("target=webmaster_region: нет projectId → unavailable, без validation", async () => {
    const { store, state } = createMemoryStore();
    const { ctx, job } = createTestContext({ kind: "integration_sync", payload: { target: "webmaster_region" } });
    const result = await createIntegrationsHandler(store).handle(ctx);
    expect(result?.completeness).toBe(0);
    const report = state.manifests.get(job.runId)?.regionBinding as { status: string };
    expect(report.status).toBe("unavailable");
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

  it("target=queries: XLSX-файл генерируется и путь пишется в манифест", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "seo-queries-xlsx-"));
    const { store, state } = createMemoryStore();
    const fetchImpl: FetchLike = async (url) => {
      const u = String(url);
      let json: unknown = {};
      if (u.endsWith("/user/")) json = { user_id: 42 };
      else if (u.includes("/search-queries/popular")) json = { count: 1, queries: [{ query_id: "q1", query_text: "перепелиное яйцо", indicators: { TOTAL_SHOWS: 100, TOTAL_CLICKS: 5, AVG_SHOW_POSITION: 3, AVG_CLICK_POSITION: 2 } }] };
      else if (u.includes("/search-queries/all/history")) json = { indicators: {} };
      return { ok: true, status: 200, text: async () => "", json: async () => json };
    };
    const { ctx, job } = createTestContext({
      kind: "integration_sync",
      payload: { target: "queries", projectId: "project-1", source: "webmaster", limit: 10 },
      env: { YANDEX_WEBMASTER_TOKEN: "token", YANDEX_WEBMASTER_HOST_ID: "https:example.ru:443" },
      reportsDir: tmp,
    });
    await createIntegrationsHandler(store, { fetchImpl }).handle(ctx);
    const report = state.manifests.get(job.runId)?.webmasterQueries as { rows: unknown[]; xlsxPath?: string };
    expect(report.rows).toHaveLength(1);
    expect(report.xlsxPath).toMatch(/^webmaster-queries-\d{4}-\d{2}-\d{2}\.\.\d{4}-\d{2}-\d{2}\.xlsx$/);
    const file = join(tmp, job.runId, report.xlsxPath!);
    expect(existsSync(file)).toBe(true);
    expect(readFileSync(file).subarray(0, 2).toString("latin1")).toBe("PK");
    const registered = state.reports.find((entry) => entry.template === "webmaster_queries");
    expect(registered).toMatchObject({ format: "xlsx" });
    expect(registered?.path?.endsWith(report.xlsxPath!)).toBe(true);
  });

  it("target=queries: нет строк → xlsxPath не пишется", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "seo-queries-empty-"));
    const { store, state } = createMemoryStore();
    const fetchImpl: FetchLike = async (url) => {
      const u = String(url);
      let json: unknown = {};
      if (u.endsWith("/user/")) json = { user_id: 42 };
      else if (u.includes("/search-queries/popular")) json = { count: 0, queries: [] };
      else if (u.includes("/search-queries/all/history")) json = { indicators: {} };
      return { ok: true, status: 200, text: async () => "", json: async () => json };
    };
    const { ctx, job } = createTestContext({
      kind: "integration_sync",
      payload: { target: "queries", projectId: "project-1", source: "webmaster", limit: 10 },
      env: { YANDEX_WEBMASTER_TOKEN: "token", YANDEX_WEBMASTER_HOST_ID: "https:example.ru:443" },
      reportsDir: tmp,
    });
    await createIntegrationsHandler(store, { fetchImpl }).handle(ctx);
    const report = state.manifests.get(job.runId)?.webmasterQueries as { rows: unknown[]; xlsxPath?: string };
    expect(report.rows).toHaveLength(0);
    expect(report.xlsxPath).toBeUndefined();
    expect(state.reports.find((entry) => entry.template === "webmaster_queries")).toBeUndefined();
  });
});
