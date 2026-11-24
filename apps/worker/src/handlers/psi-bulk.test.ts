import { describe, expect, it } from "vitest";
import type { FetchLike } from "@seo/integrations";
import { createPsiBulkHandler, type PsiBulkReport } from "./psi-bulk";
import { createMemoryStore, createTestContext, seedPage } from "./test-support";

/** F-T2-22: массовый PSI — один URL на вызов, ошибки по URL не роняют прогон. */

function psiJson(score: number) {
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
  };
}

describe("createPsiBulkHandler", () => {
  it("берёт URL из краула, пишет отчёт в manifest", async () => {
    const { store, state } = createMemoryStore();
    seedPage(state, { url: "https://site.test/" });
    seedPage(state, { url: "https://site.test/pricing" });

    const requested: string[] = [];
    const fetchImpl: FetchLike = async (url) => {
      requested.push(String(url));
      return { ok: true, status: 200, text: async () => "", json: async () => psiJson(90) };
    };

    const { ctx, job } = createTestContext({
      kind: "psi_bulk",
      payload: { strategy: "mobile", fromCrawl: true, crawlLimit: 10 },
      env: { GOOGLE_PSI_API_KEY: "test-key" },
    });
    const result = await createPsiBulkHandler(store, { fetchImpl, maxUrls: 5 }).handle(ctx);

    expect(result?.completeness).toBe(1);
    expect(requested.length).toBe(2);
    const report = state.manifests.get(job.runId)?.psiBulk as PsiBulkReport;
    expect(report.checked).toBe(2);
    expect(report.failed).toBe(0);
    expect(report.rows[0]?.performance).toBe(90);
    expect(report.rows[0]?.lcpMs).toBe(1200);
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

    await createPsiBulkHandler(store, { fetchImpl, maxUrls: 5 }).handle(ctx);
    const report = state.manifests.get(job.runId)?.psiBulk as PsiBulkReport;
    expect(report.checked).toBe(2);
    expect(report.failed).toBe(1);
    const broken = report.rows.find((row) => row.url.includes("broken"));
    expect(broken?.ok).toBe(false);
    expect(broken?.error).toBeTruthy();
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
