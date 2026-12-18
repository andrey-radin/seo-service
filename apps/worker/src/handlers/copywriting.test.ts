import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { inflateRawSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import type { FetchResult, fetchPage } from "@seo/crawler";
import type { SerpFixtureMap } from "@seo/serp";
import { createCopywritingHandler, type CopywritingBriefReport } from "./copywriting";
import { createMemoryStore, createTestContext } from "./test-support";

/** F-T2-12: ТЗ копирайтеру на фикстурах SERP и фейковом загрузчике (без сети). */

type Loader = typeof fetchPage;

const TEMP_DIRS: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join("C:/Temp/opencode", "copywriting-"));
  TEMP_DIRS.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of TEMP_DIRS.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function page(url: string, body: string, opts: Partial<FetchResult> = {}): FetchResult {
  return {
    url,
    finalUrl: url,
    status: 200,
    ok: true,
    depth: 0,
    headers: {},
    contentType: "text/html",
    charset: "utf-8",
    body,
    bytes: Buffer.byteLength(body),
    truncated: false,
    ttfbMs: 50,
    redirects: [],
    ...opts,
  };
}

function html(input: { title: string; h2?: string[]; text: string }): string {
  return (
    `<html lang="ru"><head><title>${input.title}</title></head><body>` +
    `<h1>${input.title}</h1>` +
    (input.h2 ?? []).map((heading) => `<h2>${heading}</h2>`).join("") +
    `<p>${input.text}</p></body></html>`
  );
}

function loaderFor(map: Record<string, FetchResult | Error>): Loader {
  return (async (url: string) => {
    const value = map[url];
    if (!value) throw new Error(`нет фейка для ${url}`);
    if (value instanceof Error) throw value;
    return value;
  }) as Loader;
}

const TOP = [
  "https://one.test/shtory",
  "https://two.test/",
  "https://three.test/",
  "https://four.test/",
  "https://five.test/",
];
const OUR_URL = "https://site.test/shtory";

const fixtures: SerpFixtureMap = {
  "yandex|213|desktop|монтаж штор": {
    organic: TOP.map((url, index) => ({
      url,
      title: `Монтаж штор ${index + 1}`,
      snippet: "Монтаж пластиковых штор под ключ",
      highlights: index < 3 ? ["монтаж штор"] : ["пластиковые шторы"],
    })),
  },
};

function topPages(): Record<string, FetchResult> {
  const map: Record<string, FetchResult> = {};
  TOP.forEach((url, index) => {
    map[url] = page(
      url,
      html({
        title: `Монтаж штор ${index + 1}`,
        h2:
          index === 4
            ? ["монтажа пластиковые шторы", "Цены"]
            : index === 2
              ? ["Монтаж пластиковых штор", "Отзывы"]
              : ["Монтаж пластиковых штор", "Цены"],
        text: "монтаж пластиковых штор установка",
      }),
    );
  });
  return map;
}

function payload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    projectId: "72914112-a36c-4110-b855-bc16c1cc0239",
    queries: ["монтаж штор"],
    region: "213",
    device: "desktop",
    engine: "yandex",
    topDepth: 10,
    renderJs: false,
    ...overrides,
  };
}

function reportOf(
  state: ReturnType<typeof createMemoryStore>["state"],
  runId: string,
): CopywritingBriefReport {
  const report = state.manifests.get(runId)?.copywritingBrief;
  if (!report) throw new Error("manifest.copywritingBrief пуст");
  return report as CopywritingBriefReport;
}

/** Минимальный разбор ZIP: нужен только текст `word/document.xml`. */
function documentXml(buffer: Buffer): string {
  const endOffset = buffer.length - 22;
  const count = buffer.readUInt16LE(endOffset + 10);
  let cursor = buffer.readUInt32LE(endOffset + 16);
  for (let index = 0; index < count; index += 1) {
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const name = buffer.toString("utf8", cursor + 46, cursor + 46 + nameLength);
    if (name === "word/document.xml") {
      const localNameLength = buffer.readUInt16LE(localOffset + 26);
      const localExtraLength = buffer.readUInt16LE(localOffset + 28);
      const start = localOffset + 30 + localNameLength + localExtraLength;
      return inflateRawSync(buffer.subarray(start, start + compressedSize)).toString("utf8");
    }
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  throw new Error("word/document.xml не найден");
}

describe("createCopywritingHandler", () => {
  it("собирает ТЗ: термины, структура, объём, подсветки и docx", async () => {
    const { store, state } = createMemoryStore();
    const reportsDir = tempDir();
    const { ctx } = createTestContext({
      kind: "tz_copywriting",
      payload: payload(),
      reportsDir,
    });
    const handler = createCopywritingHandler(store, {
      fetchPageImpl: loaderFor(topPages()),
      serp: { fixtures },
      now: () => new Date("2026-11-20T10:00:00.000Z"),
    });

    await handler.handle(ctx);

    const report = reportOf(state, ctx.job.runId);
    expect(report.queries).toHaveLength(1);
    const query = report.queries[0]!;
    expect(query.documents).toBe(5);
    expect(query.serp).toMatchObject({ status: "found", top: 5, checked: 5, failed: 0 });

    expect(query.terms.map((term) => term.lemma)).toEqual(
      expect.arrayContaining(["монтаж", "пластиков", "штор"]),
    );
    expect(query.terms.find((term) => term.lemma === "монтаж")?.coverage).toBe(1);

    expect(query.headings[0]).toMatchObject({
      heading: "Монтаж пластиковых штор",
      coverage: 1,
      documents: 5,
    });
    expect(query.volume).toMatchObject({ median: 11, min: 9, max: 13, documents: 5 });
    expect(query.highlights[0]).toMatchObject({ text: "монтаж штор", documents: 3 });

    expect(state.reports).toHaveLength(1);
    expect(state.reports[0]).toMatchObject({ template: "copywriting_brief", format: "docx" });
    const reportPath = state.reports[0]!.path;
    if (!reportPath) throw new Error("reports.path пуст");
    const file = readFileSync(reportPath);
    expect(file.subarray(0, 2).toString("latin1")).toBe("PK");
    expect(report.document).toMatchObject({ format: "docx", bytes: file.length });

    const xml = documentXml(file);
    expect(xml).toContain("ТЗ на SEO-копирайтинг");
    expect(xml).toContain("Запрос: «монтаж штор»");
    expect(xml).toContain("Монтаж пластиковых штор");
    expect(xml).toContain("Рекомендуемый объём: 9–13 слов");
  });

  it("с нашим URL считает underused по доле термина", async () => {
    const { store, state } = createMemoryStore();
    const { ctx } = createTestContext({
      kind: "tz_copywriting",
      payload: payload({ ourUrl: OUR_URL }),
      reportsDir: tempDir(),
    });
    const handler = createCopywritingHandler(store, {
      fetchPageImpl: loaderFor({
        ...topPages(),
        [OUR_URL]: page(
          OUR_URL,
          html({
            title: "Монтаж штор",
            h2: ["Монтаж штор"],
            text: `монтаж ${"текст ".repeat(200)}`,
          }),
        ),
      }),
      serp: { fixtures },
    });

    await handler.handle(ctx);

    const query = reportOf(state, ctx.job.runId).queries[0]!;
    const montage = query.terms.find((term) => term.lemma === "монтаж");
    expect(montage?.ourOccurrences).toBe(3);
    expect(montage?.ourShare).not.toBeNull();
    expect(montage?.underused).toBe(true);
  });

  it("без нашего URL колонка «у нас» остаётся null", async () => {
    const { store, state } = createMemoryStore();
    const { ctx } = createTestContext({
      kind: "tz_copywriting",
      payload: payload(),
      reportsDir: tempDir(),
    });
    await createCopywritingHandler(store, {
      fetchPageImpl: loaderFor(topPages()),
      serp: { fixtures },
    }).handle(ctx);

    const query = reportOf(state, ctx.job.runId).queries[0]!;
    expect(query.terms.every((term) => term.underused === null)).toBe(true);
    expect(query.terms.every((term) => term.ourShare === null)).toBe(true);
  });

  it("недоступная выдача и непрочитанные страницы → source_unavailable", async () => {
    const { store } = createMemoryStore();
    const { ctx } = createTestContext({
      kind: "tz_copywriting",
      payload: payload(),
      reportsDir: tempDir(),
    });
    const handler = createCopywritingHandler(store, {
      fetchPageImpl: loaderFor({}),
      serp: { fixtures: {} },
    });

    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "source_unavailable" });
  });

  it("browser lane и Google: без SERP-транспорта честно отказывают, с фикстурами работают", async () => {
    const { store, state } = createMemoryStore();
    const browser = createTestContext({
      kind: "tz_copywriting",
      lane: "browser",
      payload: payload({ method: "browser" }),
      reportsDir: tempDir(),
    });
    await expect(
      createCopywritingHandler(store, { fetchPageImpl: loaderFor(topPages()), serp: { fixtures } }).handle(browser.ctx),
    ).resolves.toMatchObject({ completeness: 1 });
    const report = reportOf(state, browser.job.runId);
    expect(report.queries[0]?.documents).toBeGreaterThan(0);

    const google = createTestContext({
      kind: "tz_copywriting",
      payload: payload({ engine: "google" }),
    });
    await expect(
      createCopywritingHandler(store, { fetchPageImpl: loaderFor(topPages()) }).handle(google.ctx),
    ).rejects.toMatchObject({ code: "engine_unavailable" });

    const noTransport = createTestContext({
      kind: "tz_copywriting",
      lane: "browser",
      payload: payload({ method: "browser" }),
      reportsDir: tempDir(),
    });
    await expect(
      createCopywritingHandler(store, { fetchPageImpl: loaderFor(topPages()) }).handle(noTransport.ctx),
    ).rejects.toMatchObject({ code: "engine_unavailable" });
  });

  it("пустой список запросов и битый ourUrl — ошибки валидации", async () => {
    const { store } = createMemoryStore();
    const empty = createTestContext({
      kind: "tz_copywriting",
      payload: payload({ queries: [] }),
    });
    await expect(
      createCopywritingHandler(store, { fetchPageImpl: loaderFor(topPages()) }).handle(empty.ctx),
    ).rejects.toMatchObject({ code: "validation" });

    const badUrl = createTestContext({
      kind: "tz_copywriting",
      payload: payload({ ourUrl: "ftp://site.test/" }),
    });
    await expect(
      createCopywritingHandler(store, { fetchPageImpl: loaderFor(topPages()) }).handle(badUrl.ctx),
    ).rejects.toMatchObject({ code: "validation" });
  });
});
