import { describe, expect, it } from "vitest";
import {
  CANNIBALIZATION_DEFAULTS,
  LINKING_DEFAULTS,
  analyzeLinkGraph,
  anchorFor,
  buildKeywordKeymap,
  countRankingSwitches,
  detectCannibalization,
  type PositionSnapshot,
} from "./cannibalization";

const NOW = new Date("2026-11-20T00:00:00Z");

function snapshot(overrides: Partial<PositionSnapshot> = {}): PositionSnapshot {
  return {
    keywordId: "kw-1",
    phrase: "купить котёл",
    date: "2026-11-19",
    engine: "yandex",
    region: "213",
    device: "desktop",
    organicPosition: 3,
    rankingUrl: "https://example.com/a",
    ourUrls: ["https://example.com/a"],
    status: "found",
    ...overrides,
  };
}

describe("countRankingSwitches (§17.15)", () => {
  it("считает смены между известными URL", () => {
    expect(countRankingSwitches(["a", "b", "c", "d"])).toBe(3);
    expect(countRankingSwitches(["a", "a", "b"])).toBe(1);
    expect(countRankingSwitches(["a", "a"])).toBe(0);
  });

  it("«не найдено» — не смена лидера", () => {
    expect(countRankingSwitches(["a", null, "b"])).toBe(1);
    expect(countRankingSwitches([null, null, "a"])).toBe(0);
  });
});

describe("detectCannibalization (§17.15)", () => {
  it("больше одного нашего URL в ТОП — конфликт multi_url", () => {
    const result = detectCannibalization({
      positions: [
        snapshot({
          ourUrls: ["https://example.com/a", "https://example.com/b"],
          organicPosition: 2,
        }),
      ],
      windowDays: 28,
      now: NOW,
    });
    expect(result.conflicts).toHaveLength(1);
    expect(result.conflicts[0]).toMatchObject({
      kind: "multi_url",
      severity: "warning",
      urls: ["https://example.com/a", "https://example.com/b"],
      engine: "yandex",
      region: "213",
      device: "desktop",
    });
    expect(result.conflicts[0]?.kind).toBe("multi_url");
    expect(result.keywordsScanned).toBe(1);
  });

  it("несколько наших URL вне ТОП — не конфликт", () => {
    const result = detectCannibalization({
      positions: [
        snapshot({
          ourUrls: ["https://example.com/a", "https://example.com/b"],
          organicPosition: 15,
        }),
      ],
      windowDays: 28,
      now: NOW,
    });
    expect(result.conflicts).toHaveLength(0);
  });

  it("смена ranking_url ≥3 раз за окно — конфликт ranking_switch", () => {
    const dates = ["2026-11-10", "2026-11-12", "2026-11-15", "2026-11-19"];
    const urls = ["https://example.com/a", "https://example.com/b", "https://example.com/c", "https://example.com/a"];
    const result = detectCannibalization({
      positions: dates.map((date, index) =>
        snapshot({ date, rankingUrl: urls[index]!, ourUrls: [urls[index]!] }),
      ),
      windowDays: 28,
      now: NOW,
    });
    const conflict = result.conflicts.find((item) => item.kind === "ranking_switch");
    expect(conflict).toBeDefined();
    expect(conflict?.severity).toBe("info");
    expect(conflict?.detail).toContain("3 раз");
    expect(conflict?.urls).toEqual([
      "https://example.com/a",
      "https://example.com/b",
      "https://example.com/c",
    ]);
  });

  it("две смены — ниже порога, конфликта нет", () => {
    const dates = ["2026-11-10", "2026-11-12", "2026-11-19"];
    const urls = ["https://example.com/a", "https://example.com/b", "https://example.com/c"];
    const result = detectCannibalization({
      positions: dates.map((date, index) =>
        snapshot({ date, rankingUrl: urls[index]!, ourUrls: [urls[index]!] }),
      ),
      windowDays: 28,
      now: NOW,
    });
    expect(result.conflicts.filter((item) => item.kind === "ranking_switch")).toHaveLength(0);
  });

  it("несколько target на запрос — critical multi_target", () => {
    const result = detectCannibalization({
      positions: [snapshot()],
      targets: [
        { keywordId: "kw-1", url: "https://example.com/a", isPrimary: true },
        { keywordId: "kw-1", url: "https://example.com/b", isPrimary: false },
      ],
      windowDays: 28,
      now: NOW,
    });
    const conflict = result.conflicts.find((item) => item.kind === "multi_target");
    expect(conflict).toMatchObject({
      severity: "critical",
      urls: ["https://example.com/a", "https://example.com/b"],
      engine: null,
    });
    expect(conflict?.detail).toContain("primary — https://example.com/a");
  });

  it("один target — не конфликт", () => {
    const result = detectCannibalization({
      positions: [snapshot()],
      targets: [{ keywordId: "kw-1", url: "https://example.com/a", isPrimary: true }],
      windowDays: 28,
      now: NOW,
    });
    expect(result.conflicts).toHaveLength(0);
  });

  it("срезы старше окна не учитываются и это видно в notes", () => {
    const result = detectCannibalization({
      positions: [
        snapshot({
          date: "2026-09-01",
          ourUrls: ["https://example.com/a", "https://example.com/b"],
        }),
      ],
      windowDays: 28,
      now: NOW,
    });
    expect(result.conflicts).toHaveLength(0);
    expect(result.snapshotsScanned).toBe(0);
    expect(result.notes.join(" ")).toContain("старше окна");
  });

  it("разные движки — разные серии: смены не смешиваются", () => {
    const result = detectCannibalization({
      positions: [
        snapshot({ date: "2026-11-10", engine: "yandex", rankingUrl: "https://example.com/a" }),
        snapshot({ date: "2026-11-11", engine: "google", rankingUrl: "https://example.com/b" }),
        snapshot({ date: "2026-11-12", engine: "yandex", rankingUrl: "https://example.com/b" }),
        snapshot({ date: "2026-11-13", engine: "google", rankingUrl: "https://example.com/a" }),
      ],
      windowDays: 28,
      now: NOW,
    });
    // В каждой серии ровно одна смена — порог 3 не достигнут.
    expect(result.conflicts.filter((item) => item.kind === "ranking_switch")).toHaveLength(0);
  });

  it("пороги по умолчанию совпадают с §17.15", () => {
    expect(CANNIBALIZATION_DEFAULTS.topDepth).toBe(10);
    expect(CANNIBALIZATION_DEFAULTS.minRankingSwitches).toBe(3);
  });
});

describe("anchorFor (§17.16)", () => {
  it("берёт реальный заголовок страницы", () => {
    expect(anchorFor({ url: "https://example.com/a", title: "Котлы отопления" }, "https://example.com/a")).toBe(
      "Котлы отопления",
    );
  });

  it("без заголовка — последний сегмент пути, а не выдуманная фраза", () => {
    expect(anchorFor(undefined, "https://example.com/catalog/gas-boiler/")).toBe("gas boiler");
  });

  it("для корня — хост", () => {
    expect(anchorFor(undefined, "https://example.com/")).toBe("example.com");
  });
});

describe("analyzeLinkGraph (§17.16)", () => {
  const pages = [
    { url: "https://example.com/", title: "Главная" },
    { url: "https://example.com/a", title: "Страница A" },
    { url: "https://example.com/b", title: "Страница B" },
    { url: "https://example.com/orphan", title: "Забытая" },
  ];
  const links = [
    { src: "https://example.com/", dst: "https://example.com/a", anchor: "A" },
    { src: "https://example.com/a", dst: "https://example.com/b", anchor: "B" },
    { src: "https://example.com/", dst: "https://example.com/b", anchor: "B" },
  ];

  it("находит orphan и предлагает ссылку с сильной страницы", () => {
    const report = analyzeLinkGraph({
      pages,
      links,
      startUrl: "https://example.com/",
      targets: ["https://example.com/orphan"],
    });
    expect(report.orphans).toEqual(["https://example.com/orphan"]);
    expect(report.recommendations.length).toBeGreaterThan(0);
    const rec = report.recommendations.find((item) => item.to === "https://example.com/orphan");
    expect(rec).toMatchObject({
      to: "https://example.com/orphan",
      anchor: "Забытая",
      reason: "orphan",
    });
    expect(rec?.from).not.toBe("https://example.com/orphan");
    expect(rec!.fromEquity).toBeGreaterThan(rec!.toEquity);
  });

  it("существующую ссылку повторно не рекомендует", () => {
    const report = analyzeLinkGraph({
      pages,
      links,
      startUrl: "https://example.com/",
      targets: ["https://example.com/a"],
    });
    expect(
      report.recommendations.some(
        (item) => item.from === "https://example.com/" && item.to === "https://example.com/a",
      ),
    ).toBe(false);
  });

  it("equity нормирован: сумма по страницам ≈ 1", () => {
    const report = analyzeLinkGraph({ pages, links, startUrl: "https://example.com/" });
    const total = report.top.reduce((sum, item) => sum + item.equity, 0);
    expect(total).toBeGreaterThan(0);
    expect(total).toBeLessThanOrEqual(1.0000001);
  });

  it("«слабые» анкоры видны отдельно", () => {
    const report = analyzeLinkGraph({
      pages,
      links: [
        { src: "https://example.com/", dst: "https://example.com/a", anchor: "здесь" },
        { src: "https://example.com/a", dst: "https://example.com/a", anchor: "подробнее" },
      ],
      startUrl: "https://example.com/",
    });
    expect(report.weakAnchorTargets).toContain("https://example.com/a");
  });

  it("лимит рекомендаций соблюдается", () => {
    const report = analyzeLinkGraph({
      pages,
      links: [
        { src: "https://example.com/", dst: "https://example.com/a", anchor: "A" },
        { src: "https://example.com/", dst: "https://example.com/b", anchor: "B" },
      ],
      startUrl: "https://example.com/",
      targets: pages.map((page) => page.url),
      maxRecommendations: 2,
    });
    expect(report.recommendations).toHaveLength(2);
    expect(LINKING_DEFAULTS.donorsPerTarget).toBe(2);
  });
});

describe("buildKeywordKeymap", () => {
  it("собирает SERP-факт и target-назначения по URL", () => {
    const keymap = buildKeywordKeymap({
      positions: [
        snapshot({ ourUrls: ["https://example.com/a", "https://example.com/b"], organicPosition: 4 }),
        snapshot({ keywordId: "kw-2", phrase: "монтаж котла", ourUrls: ["https://example.com/a"], organicPosition: 7 }),
      ],
      targets: [
        { keywordId: "kw-3", url: "https://example.com/c", isPrimary: true },
        { keywordId: "kw-2", url: "https://example.com/a", isPrimary: true },
      ],
      windowDays: 28,
      now: NOW,
    });
    const a = keymap.entries.find((entry) => entry.url === "https://example.com/a");
    expect(a?.keywords).toHaveLength(2);
    expect(a?.keywords.find((k) => k.keywordId === "kw-1")).toMatchObject({
      inSerpTop: true,
      position: 4,
      isTarget: false,
    });
    expect(a?.keywords.find((k) => k.keywordId === "kw-2")).toMatchObject({
      inSerpTop: true,
      position: 7,
      isTarget: true,
      isPrimaryTarget: true,
    });
    const c = keymap.entries.find((entry) => entry.url === "https://example.com/c");
    expect(c?.keywords[0]).toMatchObject({ keywordId: "kw-3", position: null, isPrimaryTarget: true });
    expect(keymap.pagesMapped).toBe(3);
    expect(keymap.keywordsMapped).toBe(3);
  });

  it("берёт последний срез серии, а не первый", () => {
    const keymap = buildKeywordKeymap({
      positions: [
        snapshot({ date: "2026-11-10", ourUrls: ["https://example.com/old"], organicPosition: 2 }),
        snapshot({ date: "2026-11-19", ourUrls: ["https://example.com/new"], organicPosition: 5 }),
      ],
      windowDays: 28,
      now: NOW,
    });
    expect(keymap.entries.map((entry) => entry.url)).toEqual(["https://example.com/new"]);
  });

  it("игнорирует срезы вне окна и URL вне ТОП", () => {
    const keymap = buildKeywordKeymap({
      positions: [
        snapshot({ date: "2026-10-01", ourUrls: ["https://example.com/stale"], organicPosition: 1 }),
        snapshot({ date: "2026-11-19", ourUrls: ["https://example.com/deep"], organicPosition: 30 }),
        snapshot({ date: "2026-11-19", keywordId: "kw-9", phrase: "пусто", ourUrls: [], organicPosition: null }),
      ],
      targets: [],
      windowDays: 28,
      now: NOW,
    });
    expect(keymap.entries).toEqual([]);
    expect(keymap.pagesMapped).toBe(0);
  });

  it("target-only ключ получает фразу из срезов окна", () => {
    const keymap = buildKeywordKeymap({
      positions: [
        snapshot({ keywordId: "kw-7", phrase: "фраза из выдачи", ourUrls: [], organicPosition: null, rankingUrl: null }),
      ],
      targets: [{ keywordId: "kw-7", url: "https://example.com/t", isPrimary: false }],
      windowDays: 28,
      now: NOW,
    });
    expect(keymap.entries[0]?.keywords[0]?.phrase).toBe("фраза из выдачи");
  });
});
