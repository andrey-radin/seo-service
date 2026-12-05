import { describe, expect, it } from "vitest";
import {
  aggregateDaily,
  computeDynamics,
  computeGeoRank,
  normalizeDomainKey,
  trackedSetHash,
  type AggregateCheck,
  type NeuroDailyMetricRecord,
} from "./aggregate";

/** F-T2-19 §13.5–13.9: агрегаты golden, честные метки, знаменатель GEO Rank. */

function check(overrides: Partial<AggregateCheck> = {}): AggregateCheck {
  return {
    engine: "yandex",
    status: "ok",
    brandMentioned: false,
    siteCited: false,
    siteSourcePosition: null,
    competitorMentions: {},
    sourceDomains: [],
    ...overrides,
  };
}

const GEO_BASE = [
  { domain: "habr.com", citations: 10, checks: 8 },
  { domain: "SEO-center", citations: 5, checks: 4 },
  { domain: "vc.ru", citations: 10, checks: 9 },
];

describe("aggregateDaily (F-T2-19)", () => {
  it("считает метрики по ok и не берёт отказы в знаменатель", () => {
    const result = aggregateDaily({
      date: "2026-03-31",
      ourDomain: "SEO-center",
      tracked: ["Аврора", "aurora.ru"],
      baseSize: 120,
      geoBase: GEO_BASE,
      checks: [
        check({
          brandMentioned: true,
          siteCited: true,
          siteSourcePosition: 1,
          competitorMentions: { Аврора: 2 },
          sourceDomains: ["SEO-center", "habr.com"],
        }),
        check({ competitorMentions: { "aurora.ru": 1 }, sourceDomains: ["aurora.ru"] }),
        check({ status: "login_required" }),
        check({
          engine: "perplexity",
          brandMentioned: true,
          competitorMentions: { Аврора: 1 },
        }),
      ],
    });

    expect(result.trackedSetHash).toBe(trackedSetHash(["SEO-center", "Аврора", "aurora.ru"]));

    const yandex = result.metrics.find((metric) => metric.engine === "yandex");
    expect(yandex).toMatchObject({
      promptsChecked: 2,
      mentionRate: 0.5,
      citationRate: 0.5,
      avgSourcePosition: 1,
      sov: 0.25,
      sovTracked: 0.25,
      geoRank: 50,
      baseSize: 120,
    });
    expect(yandex?.breakdown.checked).toBe(3);
    expect(yandex?.breakdown.failedByStatus).toEqual({ login_required: 1 });
    expect(yandex?.breakdown.denominator).toMatchObject({
      domain: "habr.com",
      value: 10,
      domainsCount: 3,
      ourCitations: 5,
      windowDays: 180,
    });

    const perplexity = result.metrics.find((metric) => metric.engine === "perplexity");
    expect(perplexity).toMatchObject({
      promptsChecked: 1,
      mentionRate: 1,
      citationRate: 0,
      avgSourcePosition: null,
      sov: 0.5,
      geoRank: 50,
    });
  });

  it("breakdown содержит интервалы Уилсона и честит малую серию повторов", () => {
    const checks = Array.from({ length: 20 }, (_, index) =>
      check({
        brandMentioned: index < 6,
        siteCited: index < 6,
        siteSourcePosition: index < 6 ? 1 : null,
      }),
    );
    const result = aggregateDaily({
      date: "2026-03-31",
      ourDomain: "SEO-center",
      tracked: [],
      baseSize: 20,
      geoBase: GEO_BASE,
      checks,
    });
    const yandex = result.metrics.find((metric) => metric.engine === "yandex");
    expect(yandex?.mentionRate).toBe(0.3);
    const ci = yandex?.breakdown.mentionRateCi as { low: number; high: number };
    expect(ci.low).toBeGreaterThan(0.14);
    expect(ci.low).toBeLessThan(0.15);
    expect(ci.high).toBeGreaterThan(0.51);
    expect(ci.high).toBeLessThan(0.53);
    expect(yandex?.breakdown.confidence).toBe(0.95);
    // 20 ok < 25 → note о недостаточной серии для ±20 п.п.
    expect(result.notes.join(" ")).toMatch(/серия повторов меньше 25/);
  });

  it("neuro-sentiment: агрегирует тональность и топ-негативные аспекты в breakdown", () => {
    const result = aggregateDaily({
      date: "2026-03-31",
      ourDomain: "SEO-center",
      tracked: [],
      baseSize: 10,
      geoBase: GEO_BASE,
      checks: [
        check({
          brandMentioned: true,
          sentiment: "positive",
          sentimentScore: 0.8,
          sentimentAspects: { quality: { sentiment: "positive" } },
        }),
        check({
          brandMentioned: true,
          sentiment: "negative",
          sentimentScore: -0.6,
          sentimentAspects: {
            price: { sentiment: "negative", note: "дорого" },
            support: { sentiment: "mixed" },
          },
        }),
        check({ brandMentioned: true }), // без sentiment — не считается
        check({ status: "captcha" }), // не-ok — не считается
      ],
    });

    const yandex = result.metrics.find((metric) => metric.engine === "yandex");
    const sentiment = yandex?.breakdown.sentiment as {
      scored: number;
      avgScore: number;
      counts: Record<string, number>;
      negativeShare: number;
      topNegativeAspects: Array<{ aspect: string; count: number }>;
    };
    expect(sentiment.scored).toBe(2);
    expect(sentiment.avgScore).toBeCloseTo(0.1, 4);
    expect(sentiment.counts).toEqual({ positive: 1, negative: 1 });
    // negative+mixed = 1 из 3 ok → 0.3333
    expect(sentiment.negativeShare).toBeCloseTo(1 / 3, 4);
    expect(sentiment.topNegativeAspects).toEqual([
      { aspect: "price", count: 1 },
      { aspect: "support", count: 1 },
    ]);
  });

  it("ноль успешных проверок — «н/д», а не нули", () => {
    const result = aggregateDaily({
      date: "2026-03-31",
      ourDomain: "SEO-center",
      tracked: [],
      baseSize: 7,
      geoBase: GEO_BASE,
      checks: [check({ status: "captcha" }), check({ status: "unavailable" })],
    });

    const yandex = result.metrics[0];
    expect(yandex?.promptsChecked).toBe(0);
    expect(yandex?.mentionRate).toBeNull();
    expect(yandex?.citationRate).toBeNull();
    expect(yandex?.avgSourcePosition).toBeNull();
    expect(yandex?.sov).toBeNull();
    expect(yandex?.sovTracked).toBeNull();
    expect(result.notes.join(" ")).toMatch(/нет успешных проверок: yandex/);
  });

  it("пустая база — GEO Rank «н/д», нулевое цитирование при непустой базе — 0", () => {
    const empty = computeGeoRank({ ourDomain: "SEO-center", base: [] });
    expect(empty).toMatchObject({
      value: null,
      denominatorDomain: null,
      denominatorValue: 0,
      ourCitations: 0,
    });

    const notCited = computeGeoRank({ ourDomain: "SEO-center", base: GEO_BASE });
    expect(notCited.value).toBe(50);

    const zero = computeGeoRank({
      ourDomain: "example.com",
      base: GEO_BASE,
    });
    expect(zero.value).toBe(0);
    expect(zero.ourCitations).toBe(0);
  });

  it("GEO Rank проектно-локален и не выходит за 100", () => {
    const result = computeGeoRank({
      ourDomain: "https://www.SEO-center/",
      base: [
        { domain: "SEO-center", citations: 12, checks: 9 },
        { domain: "habr.com", citations: 4, checks: 3 },
      ],
    });
    expect(result.value).toBe(100);
    expect(result.denominatorDomain).toBe("seo-center");
  });

  it("маркер набора отслеживаемых стабилен и не зависит от порядка/регистра", () => {
    const a = trackedSetHash(["SEO-center", "Аврора", "aurora.ru"]);
    const b = trackedSetHash(["AURORA.RU", "SEO-center", "аврора"]);
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{16}$/);
    expect(trackedSetHash(["SEO-center"])).not.toBe(a);
    expect(normalizeDomainKey("https://WWW.SEO-center/page")).toBe("seo-center");
  });

  it("динамика к прошлому агрегату и честная пометка при смене набора", () => {
    const metric = (overrides: Partial<NeuroDailyMetricRecord>): NeuroDailyMetricRecord => ({
      engine: "yandex",
      promptsChecked: 4,
      mentionRate: 0.5,
      citationRate: 0.25,
      avgSourcePosition: 2,
      sov: 0.3,
      sovTracked: 0.3,
      geoRank: 40,
      intentMentionRate: null,
      citationQualityCounts: {},
      baseSize: 100,
      trackedSetHash: "aaaa",
      breakdown: {},
      ...overrides,
    });

    const same = computeDynamics(
      [metric({ mentionRate: 0.75, geoRank: 55 })],
      [metric({ mentionRate: 0.5, geoRank: 40 })],
    );
    expect(same.deltas[0]).toMatchObject({
      mentionRateDelta: 0.25,
      citationRateDelta: 0,
      geoRankDelta: 15,
    });
    expect(same.notes).toHaveLength(0);

    const changed = computeDynamics(
      [metric({ mentionRate: 0.75, trackedSetHash: "bbbb" })],
      [metric({ mentionRate: 0.5 })],
    );
    expect(changed.deltas[0]?.mentionRateDelta).toBeNull();
    expect(changed.notes.join(" ")).toMatch(/набор отслеживаемых изменился/);

    const first = computeDynamics([metric({})], []);
    expect(first.deltas[0]?.mentionRateDelta).toBeNull();
    expect(first.notes.join(" ")).toMatch(/прошлых агрегатов нет/);
  });
});
