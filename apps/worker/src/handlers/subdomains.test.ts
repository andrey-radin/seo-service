import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { FetchLike } from "@seo/integrations";
import { createSubdomainsHandler, type SubdomainsReport } from "./subdomains";
import { createMemoryStore, createTestContext } from "./test-support";

/** F-T2-15 §17.6: поддомены из crt.sh → DNS, без брутфорса. */

function jsonResponse(value: unknown, status = 200): Awaited<ReturnType<FetchLike>> {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(value),
    json: async () => value,
  };
}

const CT_ROWS = [
  { name_value: "www.example.ru\n*.example.ru" },
  { name_value: "api.example.ru" },
  { name_value: "staging.example.ru" },
  { name_value: "example.ru" },
];

function reportOf(manifests: Map<string, Record<string, unknown>>, runId: string): SubdomainsReport {
  return manifests.get(runId)?.subdomains as SubdomainsReport;
}

describe("createSubdomainsHandler", () => {
  it("берёт имена из CT, проверяет DNS и пишет кэш + XLSX", async () => {
    const { store, state } = createMemoryStore();
    const fetchImpl: FetchLike = async () => jsonResponse(CT_ROWS);
    const asked: string[] = [];

    const { ctx, job } = createTestContext({
      kind: "subdomains_enum",
      payload: { domain: "example.ru" },
    });
    const result = await createSubdomainsHandler(store, {
      fetchImpl,
      resolveHost: async (host) => {
        asked.push(host);
        return host === "api.example.ru" ? "203.0.113.7" : null;
      },
    }).handle(ctx);

    expect(result?.completeness).toBe(1);
    const report = reportOf(state.manifests, job.runId);
    expect(report.domain).toBe("example.ru");
    expect(report.source).toBe("crt.sh");
    expect(report.found).toBe(3);
    expect(report.checked).toBe(3);
    expect(report.resolved).toBe(1);
    expect(asked.sort()).toEqual(["api.example.ru", "staging.example.ru", "www.example.ru"]);

    const api = report.rows.find((row) => row.subdomain === "api.example.ru")!;
    expect(api.resolved).toBe(true);
    expect(api.address).toBe("203.0.113.7");
    // Индексация без SERP-доступа — честный null.
    expect(api.indexed).toBeNull();

    expect(state.subdomains.size).toBe(3);
    expect(state.reports.find((item) => item.template === "subdomains")?.format).toBe("xlsx");
    expect(existsSync(join(ctx.env.REPORTS_DIR, job.runId, "subdomains.xlsx"))).toBe(true);
  });

  it("недоступность crt.sh — source_unavailable, а не «поддоменов нет»", async () => {
    const { store, state } = createMemoryStore();
    const { ctx, job } = createTestContext({
      kind: "subdomains_enum",
      payload: { domain: "example.ru" },
    });

    await expect(
      createSubdomainsHandler(store, {
        fetchImpl: async () => jsonResponse({ detail: "timeout" }, 504),
      }).handle(ctx),
    ).rejects.toMatchObject({ code: "source_unavailable" });

    expect(state.manifests.get(job.runId)?.subdomains).toBeUndefined();
    expect(state.subdomains.size).toBe(0);
  });

  it("лимит имён обрезает DNS-проверки и помечается в notes", async () => {
    const { store, state } = createMemoryStore();
    const { ctx, job } = createTestContext({
      kind: "subdomains_enum",
      payload: { domain: "example.ru" },
    });
    await createSubdomainsHandler(store, {
      fetchImpl: async () => jsonResponse(CT_ROWS),
      resolveHost: async () => null,
      maxChecks: 2,
    }).handle(ctx);

    const report = reportOf(state.manifests, job.runId);
    expect(report.found).toBe(3);
    expect(report.checked).toBe(2);
    expect(report.truncated).toBe(true);
    expect(report.notes.some((note) => note.includes("лимит 2"))).toBe(true);
  });

  it("payload.maxSubdomains задаёт объём DNS-проверок (как и смету)", async () => {
    const { store, state } = createMemoryStore();
    const { ctx, job } = createTestContext({
      kind: "subdomains_enum",
      payload: { domain: "example.ru", maxSubdomains: 2 },
    });
    await createSubdomainsHandler(store, {
      fetchImpl: async () => jsonResponse(CT_ROWS),
      resolveHost: async () => null,
    }).handle(ctx);

    const report = reportOf(state.manifests, job.runId);
    expect(report.found).toBe(3);
    expect(report.checked).toBe(2);
  });

  it("без домена — validation, в browser lane — engine_unavailable", async () => {
    const { store } = createMemoryStore();
    const missing = createTestContext({ kind: "subdomains_enum", payload: {} });
    await expect(createSubdomainsHandler(store).handle(missing.ctx)).rejects.toMatchObject({
      code: "validation",
    });

    const browser = createTestContext({
      kind: "subdomains_enum",
      payload: { domain: "example.ru" },
      lane: "browser",
    });
    await expect(createSubdomainsHandler(store).handle(browser.ctx)).rejects.toMatchObject({
      code: "engine_unavailable",
    });
  });
});
