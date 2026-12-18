import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { FetchResult } from "@seo/crawler";
import type { fetchPage } from "@seo/crawler";
import {
  createMirrorsHandler,
  groupByContent,
  mirrorFindings,
  pickMainMirror,
  type MirrorVariantRow,
} from "./mirrors";
import { createMemoryStore, createTestContext } from "./test-support";

/** F-T2-15 §17.5: зеркала http/https × www, склейка по контенту. */

const dirs: string[] = [];

function tempReportsDir(): string {
  const dir = join("C:/Temp/opencode", `mirrors-test-${Math.random().toString(36).slice(2)}`);
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

type Loader = typeof fetchPage;

function page(
  url: string,
  opts: Partial<{
    status: number;
    body: string;
    redirects: string[];
    finalUrl: string;
  }> = {},
): FetchResult {
  const status = opts.status ?? 200;
  const finalUrl = opts.finalUrl ?? url;
  return {
    url,
    finalUrl,
    status,
    ok: status >= 200 && status < 300,
    depth: 0,
    headers: { "content-type": "text/html; charset=utf-8" },
    contentType: "text/html",
    charset: "utf-8",
    body: opts.body ?? "<html><body>site</body></html>",
    bytes: 64,
    truncated: false,
    ttfbMs: 20,
    redirects: opts.redirects ?? [],
  };
}

/** Транспорт по карте URL → ответ; неизвестный URL — сетевая ошибка. */
function loaderFor(map: Record<string, FetchResult>): Loader {
  return (async (url: string) => {
    const found = map[url];
    if (!found) throw new Error(`нет маршрута: ${url}`);
    return found;
  }) as unknown as Loader;
}

function row(partial: Partial<MirrorVariantRow> & { variant: string }): MirrorVariantRow {
  return {
    variant: partial.variant,
    finalUrl: partial.finalUrl ?? partial.variant,
    status: partial.status ?? 200,
    ok: partial.ok ?? true,
    redirected: partial.redirected ?? false,
    redirects: partial.redirects ?? [],
    https: partial.https ?? partial.variant.startsWith("https://"),
    contentHash: partial.contentHash ?? null,
    ttfbMs: 20,
    robotsFound: null,
    sitemapFound: null,
    error: partial.error ?? null,
  };
}

describe("pickMainMirror", () => {
  it("предпочитает https без www и берёт finalUrl", () => {
    const main = pickMainMirror("example.ru", [
      row({ variant: "http://example.ru", https: false }),
      row({ variant: "https://example.ru", finalUrl: "https://example.ru/" }),
    ]);
    expect(main).toBe("https://example.ru/");
  });

  it("без живых вариантов — null", () => {
    expect(pickMainMirror("example.ru", [row({ variant: "http://example.ru", ok: false })])).toBeNull();
  });
});

describe("groupByContent", () => {
  it("склеивает варианты с одинаковым хэшем тела", () => {
    const groups = groupByContent([
      row({ variant: "https://example.ru", contentHash: "aaa" }),
      row({ variant: "https://www.example.ru", contentHash: "aaa" }),
      row({ variant: "http://example.ru", contentHash: "bbb" }),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.variants).toEqual(["https://example.ru", "https://www.example.ru"]);
  });

  it("не группирует недоступные варианты и одиночные хэши", () => {
    expect(
      groupByContent([
        row({ variant: "https://example.ru", contentHash: "aaa" }),
        row({ variant: "http://example.ru", contentHash: "bbb" }),
        row({ variant: "https://www.example.ru", contentHash: "aaa", ok: false }),
      ]),
    ).toEqual([]);
  });
});

describe("mirrorFindings", () => {
  it("использует только правила §17.22: https_missing и http_status_error", () => {
    const findings = mirrorFindings([
      row({ variant: "http://example.ru", https: false }),
      row({ variant: "https://example.ru", status: 503, ok: false }),
      row({ variant: "https://www.example.ru" }),
    ]);
    expect(findings.map((finding) => finding.ruleId)).toEqual([
      "https_missing",
      "http_status_error",
    ]);
    expect(findings.every((finding) => finding.evidenceRefs.length === 0)).toBe(true);
  });

  it("http-вариант, который редиректит на https, не считается проблемой", () => {
    const findings = mirrorFindings([
      row({
        variant: "http://example.ru",
        https: true,
        redirected: true,
        redirects: ["http://example.ru", "https://example.ru/"],
        finalUrl: "https://example.ru/",
      }),
    ]);
    expect(findings).toEqual([]);
  });
});

describe("createMirrorsHandler", () => {
  it("проверяет четыре варианта, пишет findings, кэш и XLSX", async () => {
    const reportsDir = tempReportsDir();
    const { store, state } = createMemoryStore();
    const html = "<html><body>same</body></html>";
    const loader = loaderFor({
      "http://example.ru": page("http://example.ru", {
        redirects: ["http://example.ru", "https://example.ru/"],
        finalUrl: "https://example.ru/",
        body: html,
      }),
      "https://example.ru": page("https://example.ru", { body: html }),
      "http://www.example.ru": page("http://www.example.ru", {
        redirects: ["http://www.example.ru", "https://example.ru/"],
        finalUrl: "https://example.ru/",
        body: html,
      }),
      "https://www.example.ru": page("https://www.example.ru", { body: html }),
      "https://example.ru/robots.txt": page("https://example.ru/robots.txt", {
        body: "User-agent: *\nSitemap: https://example.ru/sitemap.xml",
      }),
    });

    const { ctx, job } = createTestContext({
      kind: "mirrors_check",
      payload: { domain: "example.ru" },
      reportsDir,
    });

    const result = await createMirrorsHandler(store, { fetchPageImpl: loader }).handle(ctx);

    expect(result?.completeness).toBe(1);
    const report = state.manifests.get(job.runId)?.mirrors as {
      domain: string;
      mainMirror: string | null;
      variants: MirrorVariantRow[];
      duplicateGroups: unknown[];
      findingsCount: number;
    };
    expect(report.domain).toBe("example.ru");
    expect(report.variants).toHaveLength(4);
    expect(report.mainMirror).toBe("https://example.ru");
    // http-варианты уводят на https, поэтому https_missing нет.
    expect(report.findingsCount).toBe(0);
    expect(report.duplicateGroups).toHaveLength(1);
    expect(report.duplicateGroups[0]).toMatchObject({
      variants: [
        "http://example.ru",
        "http://www.example.ru",
        "https://example.ru",
        "https://www.example.ru",
      ],
    });

    expect(state.domainMirrors.get("example.ru")?.mainMirror).toBe("https://example.ru");
    const workbook = state.reports.find((item) => item.template === "mirrors");
    expect(workbook?.format).toBe("xlsx");
    expect(existsSync(join(reportsDir, job.runId, "mirrors.xlsx"))).toBe(true);
    expect(readFileSync(join(reportsDir, job.runId, "mirrors.xlsx")).length).toBeGreaterThan(500);
  });

  it("пишет https_missing, когда http-вариант отдаёт 200 без редиректа", async () => {
    const reportsDir = tempReportsDir();
    const { store, state } = createMemoryStore();
    const loader = loaderFor({
      "http://example.ru": page("http://example.ru"),
      "https://example.ru": page("https://example.ru"),
      "http://www.example.ru": page("http://www.example.ru"),
      "https://www.example.ru": page("https://www.example.ru"),
    });

    const { ctx, job } = createTestContext({
      kind: "mirrors_check",
      payload: { domain: "example.ru" },
      reportsDir,
    });
    await createMirrorsHandler(store, { fetchPageImpl: loader }).handle(ctx);

    const rules = state.findings.map((finding) => finding.ruleId).sort();
    expect(rules).toEqual(["https_missing", "https_missing"]);
    expect(state.manifests.get(job.runId)?.mirrors).toMatchObject({ findingsCount: 2 });
  });

  it("частичный отказ транспорта фиксируется в строке, а не нулями", async () => {
    const reportsDir = tempReportsDir();
    const { store, state } = createMemoryStore();
    const loader = loaderFor({
      "https://example.ru": page("https://example.ru"),
    });

    const { ctx, job } = createTestContext({
      kind: "mirrors_check",
      payload: { domain: "example.ru" },
      reportsDir,
    });
    await createMirrorsHandler(store, { fetchPageImpl: loader }).handle(ctx);

    const report = state.manifests.get(job.runId)?.mirrors as {
      variants: MirrorVariantRow[];
      notes: string[];
    };
    const failed = report.variants.filter((variant) => variant.error !== null);
    expect(failed).toHaveLength(3);
    expect(failed[0]!.status).toBeNull();
    expect(report.notes.some((note) => note.includes("не ответила"))).toBe(true);
  });

  it("без домена — validation, в browser lane — engine_unavailable", async () => {
    const { store } = createMemoryStore();
    const missing = createTestContext({ kind: "mirrors_check", payload: {} });
    await expect(createMirrorsHandler(store).handle(missing.ctx)).rejects.toMatchObject({
      code: "validation",
    });

    const browser = createTestContext({
      kind: "mirrors_check",
      payload: { domain: "example.ru" },
      lane: "browser",
    });
    await expect(createMirrorsHandler(store).handle(browser.ctx)).rejects.toMatchObject({
      code: "engine_unavailable",
    });
  });
});
