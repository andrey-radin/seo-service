import { describe, expect, it } from "vitest";
import type { FetchLike } from "@seo/integrations";
import { createPsiBulkHandler, type PsiBulkReport } from "./psi-bulk";
import { createMemoryStore, createTestContext } from "./test-support";

/** F-T2-22: массовый PSI — один URL на вызов, ошибки по URL не роняют прогон. */

function psiJson(score: number, field?: { lcpMs: number; cls: number; inpMs: number }) {
  const metrics = field === undefined
    ? null
    : {
        LARGEST_CONTENTFUL_PAINT_MS: { percentile: field.lcpMs },
        CUMULATIVE_LAYOUT_SHIFT_SCORE: { percentile: field.cls * 100 },
        INTERACTION_TO_NEXT_PAINT: { percentile: field.inpMs },
      };
  return {
    id: "x",
    lighthouseResult: {
      categories: {
        performance: { score: score / 100 },
        seo: { score: 1 },
        accessibility: { score: 0.8 },
        "best-practices": { score: 0.7 },
      },
      audits: { "largest-contentful-paint": { numericValue: 1200 } },
    },
    ...(metrics === null ? {} : { loadingExperience: { metrics } }),
  };
}

describe("createPsiBulkHandler", () => {
  it("берёт URL из краула, пишет отчёт в manifest", async () => {
    const { store, state } = createMemoryStore();
    const { ctx, job } = createTestContext({
      kind: "psi_bulk",
      payload: { strategy: "mobile", fromCrawl: true, crawlLimit: 10 },
      env: { GOOGLE_PSI_API_KEY: "test-key" },
    });
    await store.insertCrawlPage(job.runId, {
      url: "https://site.test/",
      finalUrl: "https://site.test/home",
      status: 200,
    });
    await store.insertCrawlPage(job.runId, { url: "https://site.test/pricing", status: 200 });
    await store.insertCrawlPage("another-run", { url: "https://site.test/foreign", status: 200 });

    const requested: string[] = [];
    const fetchImpl: FetchLike = async (url) => {
      requested.push(String(url));
      return { ok: true, status: 200, text: async () => "", json: async () => psiJson(90, { lcpMs: 1800, cls: 0.08, inpMs: 200 }) };
    };

    const result = await createPsiBulkHandler(store, { fetchImpl, maxUrls: 5 }).handle(ctx);

    expect(result?.completeness).toBe(1);
    const requestedUrls = requested.map((target) => new URL(target).searchParams.get("url"));
    expect(new Set(requestedUrls)).toEqual(new Set([
      "https://site.test/home",
      "https://site.test/pricing",
    ]));
    expect(requestedUrls).toHaveLength(2);
    const report = state.manifests.get(job.runId)?.psiBulk as PsiBulkReport;
    expect(report.checked).toBe(2);
    expect(report.failed).toBe(0);
    expect(report.rows[0]?.performance).toBe(90);
    expect(report.rows[0]?.lab).toEqual({ lcpMs: 1200, cls: null, inpMs: null });
    expect(report.rows[0]?.field).toEqual({ lcpMs: 1800, cls: 0.08, inpMs: 200 });
  });

  it("ошибка одного URL попадает в отчёт, остальные проверяются", async () => {
    const { store, state } = createMemoryStore();
    const { ctx, job } = createTestContext({
      kind: "psi_bulk",
      payload: {
        urls: ["https://site.test/", "https://site.test/broken"],
        strategy: "desktop",
        fromCrawl: false,
      },
      env: { GOOGLE_PSI_API_KEY: "test-key" },
    });

    const fetchImpl: FetchLike = async (url) => {
      const target = String(url);
      if (target.includes("broken")) {
        return { ok: false, status: 500, text: async () => "boom", json: async () => ({}) };
      }
      return { ok: true, status: 200, text: async () => "", json: async () => psiJson(75) };
    };

    const result = await createPsiBulkHandler(store, { fetchImpl, maxUrls: 5 }).handle(ctx);
    expect(result).toEqual({ completeness: 0.5 });
    const report = state.manifests.get(job.runId)?.psiBulk as PsiBulkReport;
    expect(report.checked).toBe(2);
    expect(report.failed).toBe(1);
    const broken = report.rows.find((row) => row.url.includes("broken"));
    const successful = report.rows.find((row) => row.url === "https://site.test/");
    expect(broken?.ok).toBe(false);
    expect(broken?.error).toBeTruthy();
    expect(broken?.lab).toBeNull();
    expect(broken?.field).toBeNull();
    expect(successful?.field).toBeNull();
    expect(successful).not.toHaveProperty("error");
    expect(report).not.toHaveProperty("status");
    expect(report).not.toHaveProperty("error");
  });

  it("все URL недоступны — completeness 0 и явное unavailable", async () => {
    const { store, state } = createMemoryStore();
    const { ctx, job } = createTestContext({
      kind: "psi_bulk",
      payload: { urls: ["https://site.test/broken", "https://site.test/timeout"], fromCrawl: false },
      env: { GOOGLE_PSI_API_KEY: "test-key" },
    });
    const fetchImpl: FetchLike = async () => ({
      ok: false,
      status: 503,
      text: async () => "unavailable",
      json: async () => ({}),
    });

    const result = await createPsiBulkHandler(store, { fetchImpl }).handle(ctx);
    expect(result).toEqual({ completeness: 0 });
    const report = state.manifests.get(job.runId)?.psiBulk as PsiBulkReport;
    expect(report).toMatchObject({
      status: "unavailable",
      error: "psi_bulk: все проверки PSI недоступны",
      checked: 2,
      failed: 2,
    });
    expect(report.rows.map((row) => row.url)).toEqual([
      "https://site.test/broken",
      "https://site.test/timeout",
    ]);
    for (const row of report.rows) {
      expect(row).toMatchObject({
        ok: false,
        performance: null,
        lab: null,
        field: null,
      });
      expect(row.error).toBeTruthy();
    }
  });

  it("без URL и без краула — validation-ошибка", async () => {
    const { store } = createMemoryStore();
    const { ctx } = createTestContext({
      kind: "psi_bulk",
      payload: { urls: [], fromCrawl: true, crawlLimit: 5 },
    });
    await expect(createPsiBulkHandler(store).handle(ctx)).rejects.toMatchObject({
      code: "validation",
    });
  });

  it("optional-шаг без URL и краула завершается unavailable, а не роняет run", async () => {
    const { store, state } = createMemoryStore();
    const { ctx, job } = createTestContext({
      kind: "psi_bulk",
      payload: { urls: [], fromCrawl: true, crawlLimit: 5, optional: true },
    });
    let requested = false;
    const fetchImpl: FetchLike = async () => {
      requested = true;
      return { ok: true, status: 200, text: async () => "", json: async () => psiJson(90) };
    };

    await expect(createPsiBulkHandler(store, { fetchImpl }).handle(ctx))
      .resolves.toEqual({ completeness: 0 });
    expect(requested).toBe(false);
    expect(state.manifests.get(job.runId)?.psiBulk).toMatchObject({
      status: "unavailable",
      checked: 0,
      failed: 0,
      rows: [],
      error: expect.stringContaining("нет URL"),
    });
  });

  it("инструмент psi_bulk зарегистрирован с корректной схемой", async () => {
    const { getTool } = await import("@seo/tools");
    const tool = getTool("psi_bulk");
    expect(tool.titleRu.length).toBeGreaterThan(0);
    // fromCrawl=false без urls — buildUnits бросает ToolInputError;
    // сама схема валидирует дефолты (strategy=mobile, fromCrawl=true).
    const parsed = tool.schema.parse({}) as { strategy: string; fromCrawl: boolean; crawlLimit: number };
    expect(parsed.strategy).toBe("mobile");
    expect(parsed.fromCrawl).toBe(true);
    expect(parsed.crawlLimit).toBe(10);
  });
});
