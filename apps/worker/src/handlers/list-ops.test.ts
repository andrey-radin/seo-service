import { describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMemoryStore, createTestContext } from "./test-support";
import {
  LIST_OPS_LIMIT,
  computeListOps,
  createListOpsHandler,
  normalizeEntry,
} from "./list-ops";

function tempReportsDir(): string {
  return mkdtempSync(join(tmpdir(), "seo-list-ops-"));
}

/** JobError.message канонический; конкретика живёт в detail. */
function detailOf(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    return (error as { detail?: string }).detail ?? "";
  }
  throw new Error("ожидалась ошибка, но её нет");
}

describe("normalizeEntry", () => {
  it("чистит URL: хост в нижнем регистре, tracking и fragment отбрасываются, путь — нет", () => {
    const entry = normalizeEntry("https://Example.COM/a/Page/?utm_source=x&b=2#top", {
      operation: "dedupe",
      left: [],
    });

    expect(entry.display).toBe("https://example.com/a/Page?b=2");
    expect(entry.display).toContain("/a/Page");
  });

  it("с psl сводит домен и URL к registrable domain", () => {
    const bare = normalizeEntry("WWW.Example.CO.UK", { operation: "dedupe", left: [], psl: true });
    const url = normalizeEntry("https://shop.example.co.uk/cart", {
      operation: "dedupe",
      left: [],
      psl: true,
    });

    expect(bare.display).toBe("example.co.uk");
    expect(url.display).toBe("example.co.uk");
    expect(url.key).toBe("example.co.uk");
  });

  it("не-домен при psl остаётся строкой и помечается invalid", () => {
    const entry = normalizeEntry("просто фраза", { operation: "dedupe", left: [], psl: true });
    expect(entry.display).toBe("просто фраза");
    expect(entry.invalid).toBe(true);
  });
});

describe("computeListOps", () => {
  it("dedupe сохраняет порядок и исходное написание первого вхождения", () => {
    const { report } = computeListOps({
      operation: "dedupe",
      left: ["  Окна  ", "окна", "Двери"],
    });

    expect(report.result.preview).toEqual(["Окна", "Двери"]);
    expect(report.stats).toMatchObject({ left: 3, result: 2, duplicatesRemoved: 1 });
  });

  it("caseSensitive=true не склеивает регистр", () => {
    const { report } = computeListOps({
      operation: "dedupe",
      left: ["Окна", "окна"],
      caseSensitive: true,
    });
    expect(report.result.count).toBe(2);
  });

  it("лемматизация склеивает перестановку слов, а normalize отдаёт маску-представление", () => {
    const dedupe = computeListOps({
      operation: "dedupe",
      left: ["пластиковые окна", "окна пластиковые"],
      lemmatize: true,
    });
    expect(dedupe.report.result.count).toBe(1);
    expect(dedupe.report.result.preview).toEqual(["пластиковые окна"]);

    const normalized = computeListOps({
      operation: "normalize",
      left: ["  Пластиковые   окна "],
      lemmatize: true,
    });
    // display не переписывается леммой — нормализация это trim/регистр, не маска.
    expect(normalized.report.result.preview).toEqual(["пластиковые   окна"]);
  });

  it("URL-список дедупится без учёта tracking-параметров, но с учётом пути", () => {
    const { report } = computeListOps({
      operation: "normalize",
      left: [
        "https://site.test/page?utm_source=a",
        "https://site.test/page",
        "https://site.test/Page",
      ],
    });
    expect(report.result.preview).toEqual([
      "https://site.test/page",
      "https://site.test/Page",
    ]);
  });

  it("intersect отдаёт только общие значения в написании левого списка", () => {
    const { report } = computeListOps({
      operation: "intersect",
      left: ["Яндекс", "Google", "Bing"],
      right: ["google", "bing", "DuckDuckGo"],
    });
    expect(report.result.preview).toEqual(["Google", "Bing"]);
    expect(report.stats.result).toBe(2);
  });

  it("difference убирает правый список, пустой right даёт весь left", () => {
    const { report } = computeListOps({
      operation: "difference",
      left: ["a", "b", "c"],
      right: ["b"],
    });
    expect(report.result.preview).toEqual(["a", "c"]);

    const empty = computeListOps({ operation: "difference", left: ["a", "b"], right: [] });
    expect(empty.report.result.count).toBe(2);
  });

  it("compare размечает added/removed/common и считает группы", () => {
    const { report, lines } = computeListOps({
      operation: "compare",
      left: ["a", "b"],
      right: ["b", "c"],
    });

    expect(lines).toEqual(["+\tc", "-\ta", "=\tb"]);
    expect(report.stats).toMatchObject({ common: 1, added: 1, removed: 1, result: 3 });
    expect(report.notes.some((note) => note.includes("'+'"))).toBe(true);
  });

  it("psl по URL-списку склеивает поддомены и пишет warning про не-домены", () => {
    const { report } = computeListOps({
      operation: "normalize",
      left: ["https://a.example.com/x", "https://b.example.com/y", "текст"],
      psl: true,
    });

    expect(report.result.preview).toEqual(["example.com", "текст"]);
    expect(report.warnings.some((warning) => warning.includes("не распознаны"))).toBe(true);
    expect(report.stats.invalid).toBe(1);
  });

  it("пустые значения отбрасываются, а не считаются дублями", () => {
    const { report } = computeListOps({ operation: "dedupe", left: ["", "  ", "a"] });
    expect(report.result.preview).toEqual(["a"]);
    expect(report.stats.duplicatesRemoved).toBe(0);
    expect(report.notes.some((note) => note.includes("пустых значений"))).toBe(true);
  });

  it("требует right для set-операций и отвергает неизвестную операцию", () => {
    expect(detailOf(() => computeListOps({ operation: "intersect", left: ["a"] }))).toMatch(
      /требует right/,
    );
    expect(detailOf(() => computeListOps({ operation: "nope" as never, left: ["a"] }))).toMatch(
      /неизвестная операция/,
    );
  });

  it("не принимает список длиннее лимита", () => {
    const left = new Array(LIST_OPS_LIMIT + 1).fill("a");
    expect(detailOf(() => computeListOps({ operation: "dedupe", left }))).toMatch(/лимит/);
  });
});

describe("createListOpsHandler", () => {
  it("пишет полный результат в файл, а в manifest — статистику и preview", async () => {
    const reportsDir = tempReportsDir();
    const { store, state } = createMemoryStore();
    const { ctx, job } = createTestContext({
      kind: "list_ops",
      payload: {
        operation: "compare",
        left: ["a", "b"],
        right: ["b", "c"],
        trim: true,
      },
      reportsDir,
    });

    const handler = createListOpsHandler(store);
    const result = await handler.handle(ctx);
    expect(result?.completeness).toBe(1);

    const report = state.manifests.get(job.runId)?.listOps as
      | { operation: string; stats: { result: number }; result: { path: string; count: number } }
      | undefined;
    expect(report?.operation).toBe("compare");
    expect(report?.result.count).toBe(3);
    expect(report?.result.path).toBe(join(reportsDir, job.runId, "list-ops-compare.txt"));
    expect(existsSync(report!.result.path)).toBe(true);
    expect(readFileSync(report!.result.path, "utf8")).toBe("+\tc\n-\ta\n=\tb\n");
  });

  it("не создаёт файл для пустого результата и говорит об этом в notes", async () => {
    const reportsDir = tempReportsDir();
    const { store, state } = createMemoryStore();
    const { ctx, job } = createTestContext({
      kind: "list_ops",
      payload: { operation: "intersect", left: ["a"], right: ["b"] },
      reportsDir,
    });

    await createListOpsHandler(store).handle(ctx);

    const report = state.manifests.get(job.runId)?.listOps as
      | { result: { path: string | null }; notes: string[] }
      | undefined;
    expect(report?.result.path).toBeNull();
    expect(report?.notes.some((note) => note.includes("результат пуст"))).toBe(true);
  });

  it("падает validation без left", async () => {
    const { store } = createMemoryStore();
    const { ctx } = createTestContext({
      kind: "list_ops",
      payload: { operation: "dedupe", left: [] },
      reportsDir: tempReportsDir(),
    });
    await expect(createListOpsHandler(store).handle(ctx)).rejects.toMatchObject({
      code: "validation",
    });
  });
});
