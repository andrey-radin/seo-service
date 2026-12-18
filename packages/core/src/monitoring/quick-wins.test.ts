import { describe, expect, it } from "vitest";
import { buildQuickWins, type QuickWinSnapshot } from "./quick-wins";

const NOW = new Date("2026-11-20T00:00:00Z");

function snapshot(overrides: Partial<QuickWinSnapshot> = {}): QuickWinSnapshot {
  return {
    keywordId: "kw-1",
    phrase: "купить котёл",
    date: "2026-11-19",
    engine: "yandex",
    region: "213",
    device: "desktop",
    organicPosition: 15,
    ourUrls: ["https://example.com/a"],
    ...overrides,
  };
}

describe("buildQuickWins", () => {
  it("ловит позиции 11–30 с нашим URL", () => {
    const result = buildQuickWins([snapshot()], { now: NOW });
    expect(result.total).toBe(1);
    expect(result.wins[0]).toMatchObject({
      phrase: "купить котёл",
      position: 15,
      url: "https://example.com/a",
    });
  });

  it("игнорирует ТОП-10, глубже 30 и чужие URL", () => {
    const result = buildQuickWins(
      [
        snapshot({ keywordId: "k1", organicPosition: 5 }),
        snapshot({ keywordId: "k2", organicPosition: 31 }),
        snapshot({ keywordId: "k3", ourUrls: [] }),
        snapshot({ keywordId: "k4", organicPosition: null }),
      ],
      { now: NOW },
    );
    expect(result.total).toBe(0);
  });

  it("берёт последний срез серии и предыдущую позицию для динамики", () => {
    const result = buildQuickWins(
      [
        snapshot({ date: "2026-11-10", organicPosition: 20 }),
        snapshot({ date: "2026-11-19", organicPosition: 14 }),
      ],
      { now: NOW },
    );
    expect(result.wins[0]).toMatchObject({ position: 14, previousPosition: 20 });
  });

  it("срез вне окна не участвует", () => {
    const result = buildQuickWins(
      [snapshot({ date: "2026-09-01", organicPosition: 12 })],
      { now: NOW, windowDays: 56 },
    );
    expect(result.total).toBe(0);
  });

  it("сортирует по позиции и режет по maxWins", () => {
    const rows = [
      snapshot({ keywordId: "k1", phrase: "б", organicPosition: 25 }),
      snapshot({ keywordId: "k2", phrase: "а", organicPosition: 12 }),
      snapshot({ keywordId: "k3", phrase: "в", organicPosition: 18 }),
    ];
    const result = buildQuickWins(rows, { now: NOW, maxWins: 2 });
    expect(result.total).toBe(3);
    expect(result.wins.map((win) => win.position)).toEqual([12, 18]);
  });
});
