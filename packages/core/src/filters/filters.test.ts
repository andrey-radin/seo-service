import { describe, expect, it } from "vitest";
import { analyzeText, type TextMetrics } from "../text/metrics";
import {
  FILTER_DEFAULT_THRESHOLDS,
  aggregateDaily,
  compareSeries,
  compareYearOverYear,
  evaluateFilters,
  type DailyPoint,
  type FilterTextPage,
} from "./index";

/** F-T2-17 §17.4: панель признаков фильтра — без диагноза и без выдумок. */

const DAY_MS = 86_400_000;
const NOW = new Date("2026-03-31T12:00:00.000Z");

function dayKey(offsetDays: number): string {
  return new Date(NOW.getTime() + offsetDays * DAY_MS).toISOString().slice(0, 10);
}

function series(days: number, value: (offset: number) => number): DailyPoint[] {
  const points: DailyPoint[] = [];
  for (let offset = days - 1; offset >= 0; offset -= 1) {
    points.push({ date: dayKey(-offset), value: value(-offset) });
  }
  return points;
}

function baseMetrics(overrides: Partial<TextMetrics> = {}): TextMetrics {
  return {
    ...analyzeText("Обычный текст страницы для проверки метрик без переспама."),
    ...overrides,
  };
}

function page(url: string, overrides: Partial<TextMetrics> = {}, topLemmaShare: number | null = null): FilterTextPage {
  return {
    url,
    title: "Заголовок",
    wordCount: 100,
    lang: "ru",
    cyrillicShare: 1,
    metrics: baseMetrics(overrides),
    topLemmaShare,
  };
}

function englishPage(url: string): FilterTextPage {
  return {
    url,
    title: "Page",
    wordCount: 100,
    lang: "en",
    cyrillicShare: 0,
    // «Плохие» по русским меркам метрики: на английском они артефакт, а не
    // признак. Панель обязана отбросить страницу по языку, а не по числам.
    metrics: baseMetrics({ wateriness: 0.9, spamminess: 0.9 }),
    topLemmaShare: null,
  };
}

const BB = {
  wateriness: 0.8,
  spamminess: 0.8,
  internalUniqueness: 0.4,
};

describe("compareSeries (медиана 4 недель по дням недели)", () => {
  it("считает базу по дням недели, а не по сумме прошлого периода", () => {
    // 4 недели базы по 100/день, затем 4 недели по 40/день.
    const points = series(56, (offset) => (offset < -27 ? 100 : 40));
    const comparison = compareSeries({ points, periodDays: 28, now: NOW });

    expect(comparison.status).toBe("ok");
    expect(comparison.expected).toBe(2_800);
    expect(comparison.actual).toBe(1_120);
    expect(comparison.ratio).toBeCloseTo(0.4, 4);
    expect(comparison.weeklyBaseline).toBeCloseTo(700, 4);
    expect(comparison.baselineDays).toBe(28);
  });

  it("не сравнивает, если в периоде есть большие пропуски", () => {
    const points = series(56, (offset) => (offset < -27 ? 100 : 40)).filter(
      (point) => point.date < dayKey(-20) || point.date > dayKey(-18),
    );
    const comparison = compareSeries({ points, periodDays: 28, now: NOW });
    expect(comparison.status).toBe("insufficient_data");
    expect(comparison.reason).toMatch(/в периоде/);
  });

  it("не сравнивает при нулевой базе", () => {
    const points = series(56, (offset) => (offset < -27 ? 0 : 10));
    const comparison = compareSeries({ points, periodDays: 28, now: NOW });
    expect(comparison.status).toBe("ok");
    expect(comparison.ratio).toBeNull();
    expect(comparison.reason).toMatch(/нулевая база/);
  });

  it("суммирует каналы на одну дату", () => {
    const aggregated = aggregateDaily([
      { date: "2026-03-01", value: 10 },
      { date: "2026-03-01", value: 5 },
      { date: "2026-03-02", value: 1 },
    ]);
    expect(aggregated.get("2026-03-01")).toBe(15);
    expect(aggregated.get("2026-03-02")).toBe(1);
  });
});

describe("compareYearOverYear", () => {
  it("сравнивает те же даты год назад при истории ≥ 12 мес", () => {
    const points: DailyPoint[] = [];
    for (let offset = -400; offset <= 0; offset += 1) {
      const date = dayKey(offset);
      // Текущий период — последние 28 дней; год назад — те же даты.
      const currentPeriod = offset >= -27;
      const lastYear = offset >= -27 - 365 && offset <= -365;
      points.push({ date, value: currentPeriod ? 40 : lastYear ? 100 : 0 });
    }

    const comparison = compareYearOverYear({ points, periodDays: 28, now: NOW });
    expect(comparison.status).toBe("ok");
    expect(comparison.actual).toBe(1_120);
    expect(comparison.expected).toBe(2_800);
    expect(comparison.ratio).toBeCloseTo(0.4, 4);
  });

  it("честно отказывается при истории меньше 12 мес", () => {
    const points = series(90, () => 100);
    const comparison = compareYearOverYear({ points, periodDays: 28, now: NOW });
    expect(comparison.status).toBe("insufficient_data");
    expect(comparison.reason).toMatch(/12 месяцев/);
  });
});

describe("evaluateFilters", () => {
  const dropped = series(56, (offset) => (offset < -27 ? 100 : 40));

  it("собирает признаки и формулирует вердикт «признаки X (уверенность N%)»", () => {
    const assessment = evaluateFilters({
      pages: [page("https://site.test/", BB), page("https://site.test/2", BB)],
      traffic: dropped,
      impressions: dropped,
      iks: 0,
      periodDays: 28,
      now: NOW,
    });

    expect(assessment.triggered).toEqual(
      expect.arrayContaining(["traffic_drop", "impressions_drop", "text_bb", "iks_zero"]),
    );
    expect(assessment.coverage).toBeGreaterThan(0.4);
    expect(assessment.confidence).toBeGreaterThan(0.5);
    expect(assessment.verdict).toMatch(/^признаки: .+\(уверенность \d+%\)$/);
    expect(assessment.verdict).not.toMatch(/фильтр применён/);
  });

  it("малый трафик — не признак: срабатывает порог ≥100 визитов/нед", () => {
    // База 50 визитов в неделю — ниже порога §17.4.
    const small = series(56, (offset) => (offset < -27 ? 7 : 2));
    const assessment = evaluateFilters({ traffic: small, periodDays: 28, now: NOW });
    const signal = assessment.signals.find((item) => item.id === "traffic_drop");
    expect(signal?.status).toBe("insufficient_data");
    expect(signal?.detail).toMatch(/малый объём/);
    expect(signal?.strength).toBeNull();
  });

  it("без данных честно пишет «недостаточно данных», а не «фильтра нет»", () => {
    const assessment = evaluateFilters({ periodDays: 28, now: NOW });
    expect(assessment.coverage).toBe(0);
    expect(assessment.verdict).toMatch(/недостаточно данных/);
    expect(assessment.triggered).toEqual([]);
    expect(assessment.notes.join(" ")).toMatch(/SERP-провайдера/);
  });

  it("ИКС = 0 — отдельный признак, ИКС > 0 — не признак", () => {
    const zero = evaluateFilters({ iks: 0, periodDays: 28, now: NOW });
    expect(zero.signals.find((item) => item.id === "iks_zero")?.status).toBe("triggered");

    const positive = evaluateFilters({ iks: 4200, periodDays: 28, now: NOW });
    expect(positive.signals.find((item) => item.id === "iks_zero")?.status).toBe("clear");
  });

  it("переоптимизация сравнивается с ТОП, без ТОПа — unavailable", () => {
    const withoutTop = evaluateFilters({
      pages: [page("https://site.test/", BB)],
      periodDays: 28,
      now: NOW,
    });
    expect(
      withoutTop.signals.find((item) => item.id === "overoptimization")?.status,
    ).toBe("unavailable");

    const withTop = evaluateFilters({
      pages: [
        page("https://site.test/", { topLemmas: [{ lemma: "котёл", count: 20, share: 0.2 }] }, 0.05),
        page("https://site.test/2", { topLemmas: [{ lemma: "котёл", count: 2, share: 0.02 }] }, 0.05),
      ],
      periodDays: 28,
      now: NOW,
    });
    const signal = withTop.signals.find((item) => item.id === "overoptimization");
    expect(signal?.status).toBe("triggered");
    expect(signal?.value).toBe(1);
  });

  it("ББ-текст не срабатывает на нормальном тексте", () => {
    const assessment = evaluateFilters({
      pages: [page("https://site.test/")],
      periodDays: 28,
      now: NOW,
    });
    expect(assessment.signals.find((item) => item.id === "text_bb")?.status).toBe("clear");
  });

  it("высокая f_max при нормальной водности/заспамленности — не «ББ»", () => {
    // Регрессия на реальный краул MDN: длинные технические статьи дают
    // classicNausea в сотнях, но это масштаб текста, а не переспам.
    const assessment = evaluateFilters({
      pages: [
        page("https://site.test/long", {
          classicNausea: 1037,
          academicNausea: 32,
          wateriness: 0.02,
          spamminess: 0.3,
          internalUniqueness: 0.95,
        }),
      ],
      periodDays: 28,
      now: NOW,
    });
    const signal = assessment.signals.find((item) => item.id === "text_bb");
    expect(signal?.status).toBe("clear");
    expect(signal?.value).toBe(0);
  });

  it("высокая водность или низкая уникальность — «ББ» без тошноты", () => {
    const assessment = evaluateFilters({
      pages: [
        page("https://site.test/water", { wateriness: 0.8, spamminess: 0.2 }),
        page("https://site.test/uniq", { wateriness: 0.1, internalUniqueness: 0.3 }),
      ],
      periodDays: 28,
      now: NOW,
    });
    const signal = assessment.signals.find((item) => item.id === "text_bb");
    expect(signal?.status).toBe("triggered");
    expect(signal?.value).toBe(2);
    expect(signal?.detail).toMatch(/водность\/заспамленность\/уникальность/);
  });

  it("нерусский текст не мерится русскими метриками — не ложный «ББ»", () => {
    // У английской страницы метрики «плохие» только потому, что стоп-слова и
    // лемматизация русские. Это артефакт, а не признак Баден-Бадена.
    const assessment = evaluateFilters({
      pages: [englishPage("https://site.test/en")],
      periodDays: 28,
      now: NOW,
    });
    const signal = assessment.signals.find((item) => item.id === "text_bb");
    expect(signal?.status).toBe("unavailable");
    expect(signal?.detail).toMatch(/нет страниц на русском/);
    expect(assessment.notes.join(" ")).toMatch(/не на русском/);
  });

  it("страница без lang, но с кириллицей считается русской", () => {
    const pageWithoutLang: FilterTextPage = {
      ...page("https://site.test/no-lang"),
      lang: null,
      cyrillicShare: 0.95,
    };
    const assessment = evaluateFilters({
      pages: [pageWithoutLang],
      periodDays: 28,
      now: NOW,
    });
    expect(assessment.signals.find((item) => item.id === "text_bb")?.status).toBe("clear");
  });

  it("порог покрытия не даёт уверенности на одном признаке", () => {
    const assessment = evaluateFilters({ iks: 0, periodDays: 28, now: NOW });
    // ИКС весит 0.05 < minCoverage 0.4: вердикт не выдаётся.
    expect(assessment.coverage).toBeLessThan(FILTER_DEFAULT_THRESHOLDS.minCoverage);
    expect(assessment.verdict).toMatch(/недостаточно данных/);
  });
});
