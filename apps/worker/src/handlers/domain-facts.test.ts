import { describe, expect, it } from "vitest";
import type { FetchLike, FetchResponse } from "@seo/integrations";
import type { FetchResult, fetchPage as FetchPageFn } from "@seo/crawler";
import type { SerpFixtureMap } from "@seo/serp";
import { createMemoryStore, createTestContext } from "./test-support";
import {
  DOMAIN_FACT_LIMITS,
  createDomainFactsHandler,
  prepareDomains,
  type DomainFactsReport,
} from "./domain-facts";

/** F-T2-06: массовый анализ доменов без сети (mock fetch + mock fetchPage). */

function jsonResponse(body: unknown, status = 200): FetchResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() {
      return JSON.stringify(body);
    },
    async json() {
      return body;
    },
  };
}

const RDAP_OK = jsonResponse({
  events: [
    { eventAction: "expiration", eventDate: "2030-01-01T00:00:00Z" },
    { eventAction: "registration", eventDate: "1995-08-14T00:00:00Z" },
  ],
});
const WAYBACK_OK = jsonResponse([["timestamp"], ["20020120142510"]]);

function sourceFetch(overrides: { rdap?: FetchResponse; wayback?: FetchResponse } = {}): FetchLike {
  return async (url) => {
    if (url.includes("rdap.org")) return overrides.rdap ?? RDAP_OK;
    if (url.includes("web.archive.org")) return overrides.wayback ?? WAYBACK_OK;
    return jsonResponse({ error: "unexpected" }, 500);
  };
}

interface PageSpec {
  tlsAuthorized?: boolean | null;
  authorizationError?: string | null;
  finalUrl?: string;
  throw?: boolean;
}

function fakeLoader(specs: Record<string, PageSpec>): typeof FetchPageFn {
  return (async (rawUrl: string) => {
    const host = new URL(rawUrl).hostname;
    const spec = specs[host];
    if (!spec || spec.throw) throw new Error(`network error for ${host}`);
    const tls =
      spec.tlsAuthorized === undefined
        ? undefined
        : {
            authorized: spec.tlsAuthorized,
            authorizationError: spec.authorizationError ?? null,
            validFrom: "2026-01-01T00:00:00Z",
            validTo: "2027-01-01T00:00:00Z",
            daysRemaining: 300,
            subject: host,
            issuer: "Test CA",
            protocol: "TLSv1.3",
          };
    const result: FetchResult = {
      url: rawUrl,
      finalUrl: spec.finalUrl ?? rawUrl,
      status: 200,
      ok: true,
      depth: 0,
      headers: {},
      contentType: "text/html",
      charset: "utf-8",
      body: "",
      bytes: 0,
      truncated: false,
      ttfbMs: 10,
      redirects: [],
      ...(tls ? { tls } : {}),
    };
    return result;
  }) as typeof FetchPageFn;
}

function payload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { domains: ["example.com"], checks: ["domain_facts", "ssl"], ...overrides };
}

function reportOf(state: ReturnType<typeof createMemoryStore>["state"], runId: string): DomainFactsReport {
  const report = state.manifests.get(runId)?.domainFacts;
  if (!report) throw new Error("manifest.domainFacts пуст");
  return report as DomainFactsReport;
}

describe("prepareDomains", () => {
  it("принимает URL/хост, сводит к PSL-домену и дедуплицирует", () => {
    const prepared = prepareDomains(
      [
        "https://www.Example.com/path?x=1",
        "example.com",
        "sub.example.com",
        "http://other.org/x",
        "localhost",
        "  ",
      ],
      100,
    );
    expect(prepared.valid.map((item) => item.domain)).toEqual(["example.com", "other.org"]);
    expect(prepared.valid[0]?.input).toBe("https://www.Example.com/path?x=1");
    expect(prepared.invalid.map((item) => item.reason)).toEqual([
      "PSL не распознал домен",
      "пустая строка",
    ]);
  });

  it("не молчит про превышение лимита", () => {
    const prepared = prepareDomains(["a.com", "b.com", "c.com"], 2);
    expect(prepared.valid).toHaveLength(2);
    expect(prepared.invalid[0]?.reason).toContain("лимит 2");
  });
});

describe("domain_fact_check: SSL и факты", () => {
  it("SSL по TLS-сокету, whois и wayback пишутся в domain_facts", async () => {
    const memory = createMemoryStore();
    const handler = createDomainFactsHandler(memory.store, {
      fetchImpl: sourceFetch(),
      fetchPageImpl: fakeLoader({
        "example.com": { tlsAuthorized: true, finalUrl: "https://example.com/" },
      }),
    });
    const { ctx, job } = createTestContext({
      kind: "domain_fact_check",
      method: "cloud",
      payload: payload(),
    });

    const result = await handler.handle(ctx);
    const report = reportOf(memory.state, job.runId);
    const row = report.rows[0];
    expect(row?.ssl).toBe(true);
    expect(row?.whoisCreated).toBe("1995-08-14T00:00:00.000Z");
    expect(row?.firstIndexedHint).toBe("2002-01-20");
    expect(row?.iks).toBeNull();
    expect(row?.iksDetail).toContain("н/д");
    expect(report.persisted).toBe(1);
    expect(result?.completeness).toBe(1);

    const saved = memory.state.domainFacts.get("example.com");
    expect(saved?.ssl).toBe(true);
    expect(saved?.whoisCreated?.toISOString()).toBe("1995-08-14T00:00:00.000Z");
    expect(saved?.firstIndexedHint?.toISOString()).toBe("2002-01-20T00:00:00.000Z");
    expect(memory.state.manifests.get(job.runId)?.domainFacts).toBeTruthy();
  });

  it("невалидный сертификат — ssl=false с причиной, а не «ок»", async () => {
    const memory = createMemoryStore();
    const handler = createDomainFactsHandler(memory.store, {
      fetchImpl: sourceFetch(),
      fetchPageImpl: fakeLoader({
        "example.com": {
          tlsAuthorized: false,
          authorizationError: "CERT_HAS_EXPIRED",
        },
      }),
    });
    const { ctx, job } = createTestContext({
      kind: "domain_fact_check",
      method: "cloud",
      payload: payload({ checks: ["ssl"] }),
    });

    await handler.handle(ctx);
    const row = reportOf(memory.state, job.runId).rows[0];
    expect(row?.ssl).toBe(false);
    expect(row?.sslDetail).toContain("CERT_HAS_EXPIRED");
  });

  it("недоступный источник — «н/д» и degraded, а не выдуманное значение", async () => {
    const memory = createMemoryStore();
    const handler = createDomainFactsHandler(memory.store, {
      fetchImpl: sourceFetch({
        rdap: jsonResponse({ error: "boom" }, 500),
        wayback: jsonResponse({ error: "boom" }, 500),
      }),
      fetchPageImpl: fakeLoader({ "example.com": { throw: true } }),
    });
    const { ctx, job } = createTestContext({
      kind: "domain_fact_check",
      method: "cloud",
      payload: payload(),
    });

    const result = await handler.handle(ctx);
    const report = reportOf(memory.state, job.runId);
    expect(report.degraded).toBe(1);
    expect(result?.completeness).toBe(0);
    expect(report.rows[0]?.ssl).toBeNull();
    expect(report.rows[0]?.whoisCreated).toBeNull();
    expect(report.rows[0]?.firstIndexedHint).toBeNull();
    expect(report.rows[0]?.errors.join(" ")).toContain("rdap");
    // Строка всё равно фиксируется: checkedAt показывает, что домен проверяли.
    expect(memory.state.domainFacts.size).toBe(1);
  });

  it("ИКС не измеряется: null и явная пометка в notes", async () => {
    const memory = createMemoryStore();
    const handler = createDomainFactsHandler(memory.store, {
      fetchImpl: sourceFetch(),
      fetchPageImpl: fakeLoader({ "example.com": { tlsAuthorized: true } }),
    });
    const { ctx, job } = createTestContext({
      kind: "domain_fact_check",
      method: "cloud",
      payload: payload(),
    });

    await handler.handle(ctx);
    const report = reportOf(memory.state, job.runId);
    expect(report.rows[0]?.iks).toBeNull();
    expect(report.notes.join(" ")).toContain("ИКС");
    expect(memory.state.domainFacts.get("example.com")?.iks).toBeNull();
  });
});

describe("domain_fact_check: индекс и зеркала", () => {
  const fixtures: SerpFixtureMap = {
    "yandex|213|desktop|site:example.com": {
      organic: [{ url: "https://www.example.com/", title: "Example" }],
    },
    "yandex|213|desktop|site:other.test": {
      organic: [{ url: "https://third.test/", title: "Не наш" }],
    },
  };

  it("site:-выдача: найденный домен — found, отсутствие — unknown", async () => {
    const memory = createMemoryStore();
    const handler = createDomainFactsHandler(memory.store, {
      serp: { fixtures },
      fetchPageImpl: fakeLoader({}),
    });
    const { ctx, job } = createTestContext({
      kind: "domain_fact_check",
      method: "cloud",
      payload: payload({ domains: ["example.com", "other.test"], checks: ["index"] }),
    });

    await handler.handle(ctx);
    const report = reportOf(memory.state, job.runId);
    const found = report.rows.find((row) => row.domain === "example.com");
    const missing = report.rows.find((row) => row.domain === "other.test");
    expect(found?.indexHint).toBe("found");
    expect(missing?.indexHint).toBe("unknown");
    expect(missing?.indexDetail).toContain("не доказывает");
    expect(report.notes.join(" ")).toContain("site:");
  });

  it("SERP-бюджет не превышается: лишние домены получают unknown", async () => {
    const memory = createMemoryStore();
    const handler = createDomainFactsHandler(memory.store, {
      serp: { fixtures },
      maxSerpQueries: 1,
      fetchPageImpl: fakeLoader({}),
    });
    const { ctx, job } = createTestContext({
      kind: "domain_fact_check",
      method: "cloud",
      payload: payload({ domains: ["example.com", "other.test"], checks: ["index"] }),
    });

    await handler.handle(ctx);
    const report = reportOf(memory.state, job.runId);
    const skipped = report.rows.find((row) => row.indexDetail?.includes("бюджет"));
    expect(skipped?.indexHint).toBe("unknown");
  });

  it("зеркало определяется по финальному URL и пишется в mirrors_cache", async () => {
    const memory = createMemoryStore();
    const handler = createDomainFactsHandler(memory.store, {
      fetchPageImpl: fakeLoader({
        "example.com": { tlsAuthorized: true, finalUrl: "https://example.com/" },
        "www.example.com": { tlsAuthorized: true, finalUrl: "https://example.com/" },
      }),
    });
    const { ctx, job } = createTestContext({
      kind: "domain_fact_check",
      method: "cloud",
      payload: payload({ checks: ["mirrors"] }),
    });

    await handler.handle(ctx);
    const report = reportOf(memory.state, job.runId);
    expect(report.rows[0]?.mirror).toBe("example.com");
    expect(memory.state.domainMirrors.get("example.com")?.mainMirror).toBe("example.com");
    expect(memory.state.domainMirrors.get("example.com")?.variants).toEqual([
      "example.com",
      "www.example.com",
    ]);
  });
});

describe("domain_fact_check: границы", () => {
  it("браузерная проверка честно не реализована", async () => {
    const memory = createMemoryStore();
    const handler = createDomainFactsHandler(memory.store, {});
    const { ctx } = createTestContext({
      kind: "domain_fact_check",
      lane: "browser",
      method: "browser",
      payload: payload(),
    });
    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "engine_unavailable" });
  });

  it("пустой список — validation", async () => {
    const memory = createMemoryStore();
    const handler = createDomainFactsHandler(memory.store, {});
    const { ctx } = createTestContext({
      kind: "domain_fact_check",
      payload: { domains: [], checks: ["ssl"] },
    });
    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "validation" });
  });

  it("мусор не пишется в domain_facts, но виден в отчёте", async () => {
    const memory = createMemoryStore();
    const handler = createDomainFactsHandler(memory.store, {
      fetchPageImpl: fakeLoader({}),
    });
    const { ctx, job } = createTestContext({
      kind: "domain_fact_check",
      payload: payload({ domains: ["localhost"], checks: ["ssl"] }),
    });

    const result = await handler.handle(ctx);
    const report = reportOf(memory.state, job.runId);
    expect(report.rows[0]?.domain).toBe("-");
    expect(report.rows[0]?.errors.join(" ")).toContain("PSL");
    expect(memory.state.domainFacts.size).toBe(0);
    expect(result?.completeness).toBe(0);
  });

  it("неизвестные проверки пропускаются с пометкой", async () => {
    const memory = createMemoryStore();
    const handler = createDomainFactsHandler(memory.store, {
      fetchImpl: sourceFetch(),
      fetchPageImpl: fakeLoader({ "example.com": { tlsAuthorized: true } }),
    });
    const { ctx, job } = createTestContext({
      kind: "domain_fact_check",
      payload: payload({ checks: ["ssl", "telepathy"] }),
    });

    await handler.handle(ctx);
    const report = reportOf(memory.state, job.runId);
    expect(report.checks).toEqual(["ssl"]);
    expect(report.notes.join(" ")).toContain("telepathy");
  });

  it("лимиты задокументированы и не расходятся с ТЗ", () => {
    expect(DOMAIN_FACT_LIMITS.maxDomains).toBe(500);
    expect(DOMAIN_FACT_LIMITS.maxSerpQueries).toBeLessThanOrEqual(100);
  });

  it("повторная проверка без фактов не затирает известное значение", async () => {
    const memory = createMemoryStore();
    const good = createDomainFactsHandler(memory.store, {
      fetchImpl: sourceFetch(),
      fetchPageImpl: fakeLoader({ "example.com": { tlsAuthorized: true } }),
    });
    const first = createTestContext({
      kind: "domain_fact_check",
      method: "cloud",
      payload: payload(),
    });
    await good.handle(first.ctx);

    const broken = createDomainFactsHandler(memory.store, {
      fetchImpl: sourceFetch({
        rdap: jsonResponse({ error: "boom" }, 500),
        wayback: jsonResponse({ error: "boom" }, 500),
      }),
      fetchPageImpl: fakeLoader({ "example.com": { throw: true } }),
    });
    const second = createTestContext({
      kind: "domain_fact_check",
      method: "cloud",
      payload: payload(),
    });
    await broken.handle(second.ctx);

    const saved = memory.state.domainFacts.get("example.com");
    expect(saved?.ssl).toBe(true);
    expect(saved?.whoisCreated?.toISOString()).toBe("1995-08-14T00:00:00.000Z");
    expect(saved?.firstIndexedHint?.toISOString()).toBe("2002-01-20T00:00:00.000Z");
  });
});
