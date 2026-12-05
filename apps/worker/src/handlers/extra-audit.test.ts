import { describe, expect, it } from "vitest";
import { createExtraAuditHandler, type ExtraAuditReport } from "./extra-audit";
import { createMemoryStore, createTestContext } from "./test-support";

/** F-T2-16 §17.22: доп. аудит-категории по evidence конкретного прогона. */

const BAD_HTML = `<!doctype html>
<html>
<head><title>Плохая страница</title></head>
<body>
  <img src="/logo.png">
  <a href="/empty"></a>
  <button></button>
  <h1>Заголовок</h1>
  <h4>Прыжок</h4>
</body>
</html>`;

const GOOD_HTML = `<!doctype html>
<html lang="ru">
<head>
  <title>Хорошая страница</title>
  <link rel="alternate" hreflang="ru" href="https://site.test/good">
</head>
<body>
  <a href="#main">К содержимому</a>
  <main>
    <h1>Заголовок</h1>
    <h2>Подзаголовок</h2>
    <img src="/logo.png" alt="логотип" width="10" height="10">
    <a href="/x">Ссылка</a>
    <button>Отправить</button>
  </main>
</body>
</html>`;

const EVIDENCE: Record<string, string> = { bad: BAD_HTML, good: GOOD_HTML };

function reader(ref: string): Promise<string | null> {
  return Promise.resolve(EVIDENCE[ref] ?? null);
}

function meta(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { contentType: "text/html", bytes: 900, ttfbMs: 120, ...extra };
}

function reportOf(
  manifests: Map<string, Record<string, unknown>>,
  runId: string,
): ExtraAuditReport {
  return manifests.get(runId)?.extraAudit as ExtraAuditReport;
}

describe("extra_audit handler (F-T2-16)", () => {
  it("считает a11y/perf по evidence, hreflang — без скора", async () => {
    const { store, state } = createMemoryStore();
    const { ctx, job } = createTestContext({
      kind: "extra_audit",
      payload: { categories: ["a11y", "perf", "hreflang"] },
    });
    await store.insertCrawlPage(job.runId, { url: "https://site.test/", evidenceRef: "bad", meta: meta() });
    await store.insertCrawlPage(job.runId, { url: "https://site.test/good", evidenceRef: "good", meta: meta() });

    await createExtraAuditHandler(store, { readEvidenceHtml: reader }).handle(ctx);

    const report = reportOf(state.manifests, job.runId);
    expect(report.pages).toMatchObject({ total: 2, audited: 2, skippedNoEvidence: 0, skippedNonHtml: 0 });
    expect(report.categories).toEqual(["a11y", "perf", "hreflang"]);
    expect(report.findings.a11y).toBeGreaterThan(0);
    expect(report.scores.a11y).toBeTypeOf("number");
    expect(report.scores.perf).toBeTypeOf("number");
    expect(report.scores.hreflang).toBeUndefined();

    const kinds = state.scores.map((score) => score.kind).sort();
    expect(kinds).toEqual(["a11y", "perf"]);
    expect(state.findings.some((finding) => finding.ruleId === "a11y_img_alt_missing")).toBe(true);
    expect(state.findings.some((finding) => finding.ruleId === "hreflang_self_missing")).toBe(false);
  });

  it("пишет честные оговорки: контраст и полевые метрики не проверяются", async () => {
    const { store, state } = createMemoryStore();
    const { ctx, job } = createTestContext({
      kind: "extra_audit",
      payload: {},
    });
    await store.insertCrawlPage(job.runId, { url: "https://site.test/", evidenceRef: "bad", meta: meta() });

    await createExtraAuditHandler(store, { readEvidenceHtml: reader }).handle(ctx);

    const report = reportOf(state.manifests, job.runId);
    const notes = report.notes.join(" ");
    expect(notes).toMatch(/контраст/i);
    expect(notes).toMatch(/LCP/);
    expect(notes).toMatch(/kind=hreflang/);
    expect(notes).toMatch(/без рендера JS/);
  });

  it("пропускает страницы без evidence и не-HTML ответы, отмечая это", async () => {
    const { store, state } = createMemoryStore();
    const { ctx, job } = createTestContext({
      kind: "extra_audit",
      payload: { categories: ["a11y"] },
    });
    await store.insertCrawlPage(job.runId, { url: "https://site.test/", evidenceRef: "bad", meta: meta() });
    await store.insertCrawlPage(job.runId, { url: "https://site.test/no-evidence", evidenceRef: null, meta: meta() });
    await store.insertCrawlPage(job.runId, { url: "https://site.test/404", status: 404, evidenceRef: "bad", meta: meta() });
    await store.insertCrawlPage(job.runId, { url: "https://site.test/doc.pdf", evidenceRef: "bad", meta: meta({ contentType: "application/pdf" }) });
    await store.insertCrawlPage(job.runId, { url: "https://site.test/broken", evidenceRef: "gone", meta: meta() });

    await createExtraAuditHandler(store, { readEvidenceHtml: reader }).handle(ctx);

    const report = reportOf(state.manifests, job.runId);
    expect(report.pages).toMatchObject({
      total: 5,
      audited: 1,
      skippedNoEvidence: 1,
      skippedNonHtml: 1,
      skippedForeignContent: 1,
      skippedUnreadable: 1,
    });
    const notes = report.notes.join(" ");
    expect(notes).toMatch(/evidence отсутствует у 1/);
    expect(notes).toMatch(/не-HTML ответы/);
    expect(notes).toMatch(/PDF/);
    expect(notes).toMatch(/evidence не читается у 1/);
  });

  it("фильтрует правила по запрошенным категориям", async () => {
    const { store, state } = createMemoryStore();
    const { ctx, job } = createTestContext({
      kind: "extra_audit",
      payload: { categories: ["perf"] },
    });
    await store.insertCrawlPage(job.runId, { url: "https://site.test/", evidenceRef: "bad", meta: meta() });

    await createExtraAuditHandler(store, { readEvidenceHtml: reader }).handle(ctx);

    const report = reportOf(state.manifests, job.runId);
    expect(report.categories).toEqual(["perf"]);
    expect(report.rules.every((entry) => entry.category === "perf")).toBe(true);
    expect(report.findings.a11y).toBe(0);
    expect(state.scores.map((score) => score.kind)).toEqual(["perf"]);
  });

  it("скор категории — доля пройденных проверок, а не формула §17.17", async () => {
    const { store, state } = createMemoryStore();
    const { ctx, job } = createTestContext({
      kind: "extra_audit",
      payload: { categories: ["a11y"] },
    });
    await store.insertCrawlPage(job.runId, { url: "https://site.test/good", evidenceRef: "good", meta: meta() });

    await createExtraAuditHandler(store, { readEvidenceHtml: reader }).handle(ctx);

    const report = reportOf(state.manifests, job.runId);
    const score = state.scores.find((entry) => entry.kind === "a11y");
    expect(score?.value).toBe(100);
    expect(score?.breakdown).toMatchObject({
      formula: "passed_checks",
      auditedPages: 1,
      rules: 17,
      totalChecks: 17,
      failedChecks: 0,
    });
    expect(report.scores.a11y).toBe(100);
  });

  it("без crawl_pages честно падает dependency_failed", async () => {
    const { store } = createMemoryStore();
    const { ctx } = createTestContext({
      kind: "extra_audit",
      payload: {},
    });

    await expect(
      createExtraAuditHandler(store, { readEvidenceHtml: reader }).handle(ctx),
    ).rejects.toMatchObject({ code: "dependency_failed" });
  });

  it("optional-шаг без crawl_pages завершается unavailable, а не роняет run", async () => {
    const { store, state } = createMemoryStore();
    const { ctx, job } = createTestContext({
      kind: "extra_audit",
      payload: { optional: true },
    });

    await expect(
      createExtraAuditHandler(store, { readEvidenceHtml: reader }).handle(ctx),
    ).resolves.toEqual({ completeness: 0 });
    expect(state.manifests.get(job.runId)?.extraAudit).toMatchObject({
      status: "unavailable",
      error: expect.stringContaining("Зависимая задача завершилась"),
    });
  });

  it("без читаемого HTML в evidence — source_unavailable, а не пустой отчёт", async () => {
    const { store, state } = createMemoryStore();
    const { ctx, job } = createTestContext({
      kind: "extra_audit",
      payload: {},
    });
    await store.insertCrawlPage(job.runId, { url: "https://site.test/", evidenceRef: "missing", meta: meta() });
    await store.insertCrawlPage("other-run", { url: "https://site.test/other", evidenceRef: "good", meta: meta() });

    await expect(
      createExtraAuditHandler(store, { readEvidenceHtml: reader }).handle(ctx),
    ).rejects.toMatchObject({ code: "source_unavailable" });
    expect(state.manifests.get(job.runId)?.extraAudit).toBeUndefined();
    expect(state.findings).toHaveLength(0);
  });

  it("optional-шаг без читаемого HTML пишет unavailable и completeness 0", async () => {
    const { store, state } = createMemoryStore();
    const { ctx, job } = createTestContext({
      kind: "extra_audit",
      payload: { optional: true },
    });
    await store.insertCrawlPage(job.runId, { url: "https://site.test/", evidenceRef: "missing", meta: meta() });
    await store.insertCrawlPage("other-run", { url: "https://site.test/other", evidenceRef: "good", meta: meta() });

    await expect(
      createExtraAuditHandler(store, { readEvidenceHtml: reader }).handle(ctx),
    ).resolves.toEqual({ completeness: 0 });
    expect(state.manifests.get(job.runId)?.extraAudit).toMatchObject({
      status: "unavailable",
      error: expect.stringContaining("Источник данных временно недоступен"),
    });
    expect(state.findings).toHaveLength(0);
  });

  it("в browser lane — engine_unavailable: статический аудит браузера не требует", async () => {
    const { store } = createMemoryStore();
    const { ctx } = createTestContext({ kind: "extra_audit", lane: "browser" });

    await expect(
      createExtraAuditHandler(store, { readEvidenceHtml: reader }).handle(ctx),
    ).rejects.toMatchObject({ code: "engine_unavailable" });
  });
});

describe("hreflang reciprocal (post-pass)", () => {
  it("цель без обратной hreflang-ссылки — находка на странице-источнике", async () => {
    EVIDENCE["hl-ru"] = `<!doctype html><html lang="ru"><head>
      <link rel="alternate" hreflang="ru" href="https://site.test/">
      <link rel="alternate" hreflang="en" href="https://site.test/en">
    </head><body><h1>ru</h1></body></html>`;
    EVIDENCE["hl-en"] = `<!doctype html><html lang="en"><head>
      <link rel="alternate" hreflang="en" href="https://site.test/en">
    </head><body><h1>en</h1></body></html>`;

    const { store, state } = createMemoryStore();
    const { ctx, job } = createTestContext({
      kind: "extra_audit",
      payload: { categories: ["hreflang"] },
    });
    await store.insertCrawlPage(job.runId, { url: "https://site.test/", evidenceRef: "hl-ru", meta: meta() });
    await store.insertCrawlPage(job.runId, { url: "https://site.test/en", evidenceRef: "hl-en", meta: meta() });

    await createExtraAuditHandler(store, { readEvidenceHtml: reader }).handle(ctx);

    const reciprocal = state.findings.filter((f) => f.ruleId === "hreflang_reciprocal_missing");
    expect(reciprocal).toHaveLength(1);
    expect(reciprocal[0]!.url).toBe("https://site.test/");
  });

  it("взаимные hreflang без находок; x-default не требует обратной ссылки", async () => {
    EVIDENCE["hl2-ru"] = `<!doctype html><html lang="ru"><head>
      <link rel="alternate" hreflang="ru" href="https://site.test/hl2">
      <link rel="alternate" hreflang="en" href="https://site.test/hl2-en">
      <link rel="alternate" hreflang="x-default" href="https://site.test/hl2-en">
    </head><body><h1>ru</h1></body></html>`;
    EVIDENCE["hl2-en"] = `<!doctype html><html lang="en"><head>
      <link rel="alternate" hreflang="en" href="https://site.test/hl2-en">
      <link rel="alternate" hreflang="ru" href="https://site.test/hl2">
      <link rel="alternate" hreflang="x-default" href="https://site.test/hl2-en">
    </head><body><h1>en</h1></body></html>`;
    const { store, state } = createMemoryStore();
    const { ctx, job } = createTestContext({
      kind: "extra_audit",
      payload: { categories: ["hreflang"] },
    });
    await store.insertCrawlPage(job.runId, { url: "https://site.test/hl2", evidenceRef: "hl2-ru", meta: meta() });
    await store.insertCrawlPage(job.runId, { url: "https://site.test/hl2-en", evidenceRef: "hl2-en", meta: meta() });

    await createExtraAuditHandler(store, { readEvidenceHtml: reader }).handle(ctx);

    expect(state.findings.filter((f) => f.ruleId === "hreflang_reciprocal_missing")).toHaveLength(0);
  });
});
