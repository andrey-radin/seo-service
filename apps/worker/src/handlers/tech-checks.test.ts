import { describe, expect, it } from "vitest";
import type { FetchResult, TlsInfo } from "@seo/crawler";
import type { fetchPage } from "@seo/crawler";
import {
  auditTechChecks,
  createTechChecksHandler,
  followChain,
  rowFromChain,
  summarize,
  TECH_CHECK_LIMITS,
} from "./tech-checks";
import { createMemoryStore, createTestContext, fullPage, mapTransport, resolvePublic, seedPage } from "./test-support";

type Loader = typeof fetchPage;

const SECURITY_ALL = {
  "strict-transport-security": "max-age=31536000",
  "content-security-policy": "default-src 'self'",
  "x-frame-options": "DENY",
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
};

function page(
  url: string,
  opts: Partial<{
    status: number;
    headers: Record<string, string>;
    body: string;
    ttfbMs: number;
    bytes: number;
    tls: TlsInfo;
  }> = {},
): FetchResult {
  const body = opts.body ?? "<html><body>ok</body></html>";
  const status = opts.status ?? 200;
  return {
    url,
    finalUrl: url,
    status,
    ok: status < 400,
    depth: 0,
    headers: opts.headers ?? {},
    contentType: "text/html",
    charset: "utf-8",
    body,
    bytes: opts.bytes ?? Buffer.byteLength(body),
    truncated: false,
    ttfbMs: opts.ttfbMs ?? 12,
    redirects: [],
    ...(opts.tls ? { tls: opts.tls } : {}),
  };
}

function tls(overrides: Partial<TlsInfo> = {}): TlsInfo {
  return {
    authorized: true,
    authorizationError: null,
    validFrom: "Sep  1 00:00:00 2026 GMT",
    validTo: "Dec 30 23:59:59 2026 GMT",
    daysRemaining: 41,
    subject: "site.test",
    issuer: "Let's Encrypt",
    protocol: "TLSv1.3",
    ...overrides,
  };
}

function loaderFor(map: Record<string, FetchResult | Error>): Loader {
  return (async (url: string) => {
    const found = map[url];
    if (found === undefined) throw new Error(`ECONNREFUSED ${url}`);
    if (found instanceof Error) throw found;
    return found;
  }) as Loader;
}

const defaultInput = {
  followRedirects: true,
  checkSsl: true,
  checkHeaders: true,
  thresholds: {},
} as const;

describe("followChain", () => {
  const options = {
    timeoutMs: 1_000,
    maxBytes: 1024,
    maxRedirectHops: 5,
    followRedirects: true,
  };

  it("снимает цепочку по хопам и отдаёт финальный ответ", async () => {
    const loader = loaderFor({
      "https://site.test/a": page("https://site.test/a", {
        status: 301,
        headers: { location: "/b" },
        ttfbMs: 30,
      }),
      "https://site.test/b": page("https://site.test/b", { ttfbMs: 40 }),
    });

    const chain = await followChain(loader, "https://site.test/a", options);

    expect(chain.error).toBeNull();
    expect(chain.loop).toBe(false);
    expect(chain.hops).toEqual([
      { url: "https://site.test/a", status: 301, location: "https://site.test/b", ttfbMs: 30 },
      { url: "https://site.test/b", status: 200, location: null, ttfbMs: 40 },
    ]);
    expect(chain.final?.status).toBe(200);
  });

  it("followRedirects=false отдаёт сам редирект как результат", async () => {
    const loader = loaderFor({
      "https://site.test/a": page("https://site.test/a", {
        status: 302,
        headers: { location: "https://site.test/b" },
      }),
    });

    const chain = await followChain(loader, "https://site.test/a", {
      ...options,
      followRedirects: false,
    });

    expect(chain.hops).toHaveLength(1);
    expect(chain.final?.status).toBe(302);
    expect(chain.error).toBeNull();
  });

  it("ловит цикл, а не крутится до лимита", async () => {
    const loader = loaderFor({
      "https://site.test/a": page("https://site.test/a", {
        status: 302,
        headers: { location: "/b" },
      }),
      "https://site.test/b": page("https://site.test/b", {
        status: 302,
        headers: { location: "/a" },
      }),
    });

    const chain = await followChain(loader, "https://site.test/a", options);
    expect(chain.loop).toBe(true);
    expect(chain.hops).toHaveLength(2);
  });

  it("останавливается на лимите хопов с явной ошибкой", async () => {
    const map: Record<string, FetchResult> = {};
    for (let index = 0; index < 5; index += 1) {
      map[`https://site.test/${index}`] = page(`https://site.test/${index}`, {
        status: 302,
        headers: { location: `/${index + 1}` },
      });
    }
    const chain = await followChain(loaderFor(map), "https://site.test/0", {
      ...options,
      maxRedirectHops: 3,
    });

    expect(chain.error).toContain("длиннее 3");
    expect(chain.hops).toHaveLength(3);
  });

  it("ошибку транспорта превращает в результат, а не в исключение", async () => {
    const chain = await followChain(loaderFor({}), "https://site.test/dead", options);
    expect(chain.final).toBeNull();
    expect(chain.hops).toEqual([]);
    expect(chain.error).toContain("ECONNREFUSED");
  });
});

describe("rowFromChain", () => {
  const rowOptions = {
    followRedirects: true,
    checkSsl: true,
    checkHeaders: true,
    ttfbWarnMs: 1_500,
    tlsExpiryWarnDays: 30,
  };

  it("собирает метрики, цепочку и security-заголовки", () => {
    const row = rowFromChain(
      "https://site.test/a",
      {
        hops: [
          { url: "https://site.test/a", status: 301, location: "https://site.test/b", ttfbMs: 30 },
          { url: "https://site.test/b", status: 200, location: null, ttfbMs: 40 },
        ],
        final: page("https://site.test/b", {
          headers: SECURITY_ALL,
          ttfbMs: 40,
          bytes: 777,
          tls: tls(),
        }),
        error: null,
        loop: false,
      },
      rowOptions,
    );

    expect(row.finalUrl).toBe("https://site.test/b");
    expect(row.status).toBe(200);
    expect(row.ok).toBe(true);
    expect(row.https).toBe(true);
    expect(row.redirectCount).toBe(1);
    expect(row.chainTtfbMs).toBe(70);
    expect(row.bytes).toBe(777);
    expect(row.securityHeaders?.every((header) => header.present)).toBe(true);
    expect(row.tls?.daysRemaining).toBe(41);
    expect(row.issues).toEqual([]);
  });

  it("HTTP без HTTPS: tls пуст, статус есть", () => {
    const row = rowFromChain(
      "http://site.test/",
      {
        hops: [{ url: "http://site.test/", status: 200, location: null, ttfbMs: 5 }],
        final: page("http://site.test/", { headers: SECURITY_ALL }),
        error: null,
        loop: false,
      },
      rowOptions,
    );

    expect(row.https).toBe(false);
    expect(row.tls).toBeNull();
    expect(row.issues).toContain("HTTP без HTTPS");
  });

  it("проблемы TLS: просрочен, истекает, не прошёл проверку", () => {
    const expired = rowFromChain(
      "https://site.test/",
      {
        hops: [{ url: "https://site.test/", status: 200, location: null, ttfbMs: 5 }],
        final: page("https://site.test/", { tls: tls({ daysRemaining: -3 }) }),
        error: null,
        loop: false,
      },
      rowOptions,
    );
    expect(expired.tls?.issues.some((issue) => issue.includes("просрочен"))).toBe(true);

    const expiring = rowFromChain(
      "https://site.test/",
      {
        hops: [{ url: "https://site.test/", status: 200, location: null, ttfbMs: 5 }],
        final: page("https://site.test/", { tls: tls({ daysRemaining: 7 }) }),
        error: null,
        loop: false,
      },
      rowOptions,
    );
    expect(expiring.tls?.issues.some((issue) => issue.includes("истекает через 7"))).toBe(true);

    const untrusted = rowFromChain(
      "https://site.test/",
      {
        hops: [{ url: "https://site.test/", status: 200, location: null, ttfbMs: 5 }],
        final: page("https://site.test/", {
          tls: tls({ authorized: false, authorizationError: "CERT_HAS_EXPIRED" }),
        }),
        error: null,
        loop: false,
      },
      rowOptions,
    );
    expect(untrusted.tls?.issues.some((issue) => issue.includes("CERT_HAS_EXPIRED"))).toBe(true);
  });

  it("медленный TTFB и длинная цепочка попадают в issues", () => {
    const hops = [0, 1, 2, 3].map((index) => ({
      url: `https://site.test/${index}`,
      status: 302,
      location: `https://site.test/${index + 1}`,
      ttfbMs: 10,
    }));
    const row = rowFromChain(
      "https://site.test/0",
      {
        hops,
        final: page("https://site.test/3", { ttfbMs: 2_400, tls: tls() }),
        error: null,
        loop: false,
      },
      rowOptions,
    );

    expect(row.issues.some((issue) => issue.includes("медленный TTFB: 2400"))).toBe(true);
    expect(row.issues.some((issue) => issue.includes("длинная redirect-цепочка: 3"))).toBe(true);
  });

  it("checkHeaders=false не считает отсутствующие заголовки", () => {
    const row = rowFromChain(
      "https://site.test/",
      {
        hops: [{ url: "https://site.test/", status: 200, location: null, ttfbMs: 5 }],
        final: page("https://site.test/", { tls: tls() }),
        error: null,
        loop: false,
      },
      { ...rowOptions, checkHeaders: false },
    );

    expect(row.securityHeaders).toBeNull();
    expect(summarize([row]).missingHeaders).toEqual({});
  });
});

describe("auditTechChecks", () => {
  it("считает сводку: статусы, https, редиректы, отсутствующие заголовки", async () => {
    const loader = loaderFor({
      "https://site.test/": page("https://site.test/", {
        headers: SECURITY_ALL,
        tls: tls(),
      }),
      "https://site.test/old": page("https://site.test/old", {
        status: 301,
        headers: { location: "/new" },
      }),
      "https://site.test/new": page("https://site.test/new", {
        headers: { "x-content-type-options": "nosniff" },
        tls: tls({ daysRemaining: 100 }),
        ttfbMs: 2_000,
      }),
      "http://site.test/plain": page("http://site.test/plain", { headers: {} }),
      "https://site.test/broken": page("https://site.test/broken", { status: 503, tls: tls() }),
    });

    const report = await auditTechChecks(
      {
        urls: [
          "https://site.test/",
          "https://site.test/old",
          "http://site.test/plain",
          "https://site.test/broken",
          "https://site.test/loop-a",
        ],
        ...defaultInput,
      },
      { loader, timeoutMs: 1_000 },
    );

    expect(report.urlCount).toBe(5);
    expect(report.checked).toBe(4);
    expect(report.failed).toBe(1);
    expect(report.summary.statusOk).toBe(3);
    expect(report.summary.statusError).toBe(1);
    expect(report.summary.https).toBe(3);
    expect(report.summary.http).toBe(1);
    expect(report.summary.redirected).toBe(1);
    expect(report.summary.redirectsTotal).toBe(1);
    expect(report.summary.slow).toBe(1);
    expect(report.summary.missingHeaders["content-security-policy"]).toBe(3);
    expect(report.summary.averageTtfbMs).not.toBeNull();

    const errorRow = report.rows.find((row) => row.url === "https://site.test/loop-a");
    expect(errorRow?.error).toContain("ECONNREFUSED");
    expect(errorRow?.status).toBeNull();

    const brokenRow = report.rows.find((row) => row.url === "https://site.test/broken");
    expect(brokenRow?.issues).toContain("Код ответа 503");
  });

  it("уважает followRedirects=false: остаётся 301, цепочка из одного хопа", async () => {
    const loader = loaderFor({
      "https://site.test/old": page("https://site.test/old", {
        status: 301,
        headers: { location: "/new" },
      }),
    });

    const report = await auditTechChecks(
      { urls: ["https://site.test/old"], ...defaultInput, followRedirects: false },
      { loader, timeoutMs: 1_000 },
    );

    expect(report.rows[0]?.status).toBe(301);
    expect(report.rows[0]?.redirectCount).toBe(0);
    expect(report.options.followRedirects).toBe(false);
  });

  it("дедуп и лимит списка — до запросов", async () => {
    let calls = 0;
    const loader = (async (url: string) => {
      calls += 1;
      return page(url);
    }) as Loader;

    const report = await auditTechChecks(
      {
        urls: ["https://site.test/#a", "https://site.test/", "https://site.test/"],
        ...defaultInput,
      },
      { loader, timeoutMs: 1_000 },
    );

    expect(report.urlCount).toBe(1);
    expect(calls).toBe(1);
  });

  it("порог TTFB можно переопределить через scoring thresholds", async () => {
    const loader = loaderFor({
      "https://site.test/": page("https://site.test/", { ttfbMs: 900, tls: tls() }),
    });

    const report = await auditTechChecks(
      { urls: ["https://site.test/"], ...defaultInput, thresholds: { ttfbWarnMs: 500 } },
      { loader, timeoutMs: 1_000 },
    );

    expect(report.rows[0]?.issues.some((issue) => issue.includes("медленный TTFB"))).toBe(true);
    expect(report.options.ttfbWarnMs).toBe(500);
  });
});

describe("createTechChecksHandler", () => {
  it("kind=checks пишет отчёт в manifest.techChecks", async () => {
    const { store, state } = createMemoryStore();
    const loader = loaderFor({
      "https://site.test/": page("https://site.test/", {
        headers: SECURITY_ALL,
        tls: tls(),
        ttfbMs: 120,
      }),
    });

    const { ctx, job } = createTestContext({
      kind: "checks",
      payload: { urls: ["https://site.test/"], followRedirects: true },
    });

    const handler = createTechChecksHandler(store, { fetchPageImpl: loader });
    const result = await handler.handle(ctx);
    expect(result?.completeness).toBe(1);

    const report = state.manifests.get(job.runId)?.techChecks as
      | { urlCount: number; checked: number; summary: { https: number } }
      | undefined;
    expect(report?.urlCount).toBe(1);
    expect(report?.checked).toBe(1);
    expect(report?.summary.https).toBe(1);
  });

  it("fromCrawl берёт URL из crawl_pages прогона и пропускает ошибки", async () => {
    const { store, state } = createMemoryStore();
    seedPage(state, {
      url: "https://site.test/",
      finalUrl: "https://site.test/home",
      status: 200,
    });
    seedPage(state, { url: "https://site.test/redirect", status: 301 });
    seedPage(state, { url: "https://site.test/gone", status: 404 });

    const loader = loaderFor({
      "https://site.test/home": page("https://site.test/home", {
        headers: SECURITY_ALL,
        tls: tls(),
      }),
      "https://site.test/redirect": page("https://site.test/redirect", {
        headers: SECURITY_ALL,
        tls: tls(),
      }),
    });

    const { ctx, job } = createTestContext({
      kind: "checks",
      payload: { mode: "tech_checks", fromCrawl: true },
    });
    await createTechChecksHandler(store, { fetchPageImpl: loader }).handle(ctx);

    const report = state.manifests.get(job.runId)?.techChecks as
      | { urlCount: number; checked: number }
      | undefined;
    // 404-страница краула в проверки не попадает.
    expect(report?.urlCount).toBe(2);
    expect(report?.checked).toBe(2);
  });

  it("без urls падает validation", async () => {
    const { store } = createMemoryStore();
    const { ctx } = createTestContext({ kind: "checks", payload: {} });
    const handler = createTechChecksHandler(store, { fetchPageImpl: loaderFor({}) });
    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "validation" });
  });

  it("browser lane без renderJs честно engine_unavailable", async () => {
    const { store } = createMemoryStore();
    const { ctx } = createTestContext({
      kind: "checks",
      lane: "browser",
      payload: { urls: ["https://site.test/"] },
    });
    const handler = createTechChecksHandler(store, { fetchPageImpl: loaderFor({}) });
    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "engine_unavailable" });
  });

  it("renderJs=true: сохраняет HTTP-поля и добавляет rendered", async () => {
    const { store, state } = createMemoryStore();
    const { ctx, job } = createTestContext({
      kind: "checks",
      lane: "browser",
      payload: { urls: ["https://site.test/"], renderJs: true },
    });
    let closed = false;
    const renderTransport = Object.assign(
      mapTransport({ "https://site.test/": fullPage("После JS") }),
      { close: async () => { closed = true; } },
    );
    const httpLoader = loaderFor({
      "https://site.test/": page("https://site.test/", { headers: SECURITY_ALL, tls: tls() }),
    });
    const handler = createTechChecksHandler(store, {
      fetchPageImpl: httpLoader,
      renderTransportFactory: async () => renderTransport,
      resolveHost: resolvePublic,
    });
    await handler.handle(ctx);
    const report = state.manifests.get(job.runId)?.techChecks as {
      rows: Array<{ status: number | null; tls: unknown; rendered?: { status: number | null; error: string | null } }>;
    };
    expect(report.rows[0]?.status).toBe(200);
    expect(report.rows[0]?.tls).not.toBeNull();
    expect(report.rows[0]?.rendered).toMatchObject({ status: 200, error: null });
    expect(closed).toBe(true);
  });

  it("kind=checks не подменяет доп. аудит (F-T2-16 живёт в extra_audit)", async () => {
    const { store } = createMemoryStore();
    const { ctx } = createTestContext({
      kind: "checks",
      payload: { mode: "extra_categories", projectId: null },
    });
    const handler = createTechChecksHandler(store, { fetchPageImpl: loaderFor({}) });
    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "validation" });
  });
});

describe("TECH_CHECK_LIMITS", () => {
  it("пороги зафиксированы в коде и попадают в отчёт", async () => {
    const report = await auditTechChecks(
      { urls: ["https://site.test/"], ...defaultInput },
      { loader: loaderFor({ "https://site.test/": page("https://site.test/") }), timeoutMs: 1_000 },
    );
    expect(report.options.ttfbWarnMs).toBe(TECH_CHECK_LIMITS.ttfbWarnMs);
    expect(report.options.tlsExpiryWarnDays).toBe(TECH_CHECK_LIMITS.tlsExpiryWarnDays);
    expect(report.options.maxRedirectHops).toBe(TECH_CHECK_LIMITS.maxRedirectHops);
  });
});
