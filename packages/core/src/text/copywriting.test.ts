import { describe, expect, it } from "vitest";
import {
  buildCopywritingTerms,
  clusterHeadings,
  collectHighlights,
  contentLemmas,
  recommendedVolume,
  type CopywritingDocument,
} from "./copywriting";

/** F-T2-12 (§17.7): tf-idf, кластеры H2, объём, подсветки — golden-числа. */

const DOCS: CopywritingDocument[] = [
  { url: "https://a.test/", text: "монтаж монтаж установка", h2: [], wordCount: 3 },
  { url: "https://b.test/", text: "монтаж цена", h2: [], wordCount: 2 },
  { url: "https://c.test/", text: "монтаж установка цена", h2: [], wordCount: 3 },
];

function termOf(result: ReturnType<typeof buildCopywritingTerms>, lemma: string) {
  const found = result.terms.find((term) => term.lemma === lemma);
  if (!found) throw new Error(`термин ${lemma} не найден`);
  return found;
}

describe("contentLemmas", () => {
  it("лемматизирует и выкидывает стоп-слова и короткие токены", () => {
    expect(contentLemmas("Монтаж окон и цены")).toEqual(["монтаж", "окон", "цен"]);
    expect(contentLemmas("в на и")).toEqual([]);
  });

  it("не тащит в термины английские служебные слова", () => {
    expect(contentLemmas("The PostgreSQL documentation for the server")).toEqual([
      "postgresql",
      "documentation",
      "server",
    ]);
  });

  it("отбрасывает числа и диапазоны", () => {
    expect(contentLemmas("Copyright 1996-2026 PostgreSQL 18")).toEqual(["copyright", "postgresql"]);
  });
});

describe("buildCopywritingTerms", () => {
  it("считает tf-idf по формулам §17.7", () => {
    const result = buildCopywritingTerms(DOCS);

    expect(result.documents).toBe(3);
    expect(result.terms.map((term) => term.lemma)).toEqual(["монтаж", "цен", "установк"]);

    const montage = termOf(result, "монтаж");
    expect(montage).toMatchObject({
      documentFrequency: 3,
      coverage: 1,
      occurrences: 4,
      tf: 0.5,
      idf: 0.6931,
      tfidf: 0.3466,
      ourOccurrences: null,
      ourShare: null,
      underused: null,
    });

    const price = termOf(result, "цен");
    expect(price).toMatchObject({ documentFrequency: 2, coverage: 0.6667, occurrences: 2 });
    expect(price.tf).toBe(0.2778);
    expect(price.idf).toBe(0.9163);
    expect(price.tfidf).toBe(0.2545);
  });

  it("фильтрует термины ниже порога покрытия и считает отброшенные", () => {
    const result = buildCopywritingTerms(DOCS, { minCoverage: 0.9 });
    expect(result.terms.map((term) => term.lemma)).toEqual(["монтаж"]);
    expect(result.filteredByCoverage).toBe(2);
  });

  it("помечает недоиспользованный термин только при наличии нашей страницы", () => {
    const withOurPage = buildCopywritingTerms(DOCS, {
      ourText: "монтаж",
      ourWordCount: 100,
    });
    const montage = termOf(withOurPage, "монтаж");
    expect(montage.ourOccurrences).toBe(1);
    expect(montage.ourShare).toBe(10);
    expect(montage.topShare).toBe(500);
    expect(montage.underused).toBe(true);

    const enough = buildCopywritingTerms(DOCS, {
      ourText: "монтаж ".repeat(60),
      ourWordCount: 100,
    });
    expect(termOf(enough, "монтаж").underused).toBe(false);
  });

  it("без нашей страницы underused = null, а не «да»", () => {
    const result = buildCopywritingTerms(DOCS, { maxTerms: 1 });
    expect(result.terms).toHaveLength(1);
    expect(result.terms[0]!.underused).toBeNull();
  });
});

describe("clusterHeadings", () => {
  it("склеивает словоформы по леммам и отсекает кластеры ниже 30% TOP", () => {
    const documents = [
      { url: "u1", h2: ["Монтаж пластиковых штор", "Цены"] },
      { url: "u2", h2: ["монтажа пластиковые шторы", "Цены"] },
      { url: "u3", h2: ["Монтаж пластиковых штор", "Отзывы"] },
      { url: "u4", h2: ["Монтаж пластиковых штор", "Цены"] },
      { url: "u5", h2: ["монтажа пластиковые шторы"] },
    ];

    const clusters = clusterHeadings(documents);
    expect(clusters).toHaveLength(2);
    expect(clusters[0]).toMatchObject({
      lemmaKey: "монтаж пластиков штор",
      heading: "Монтаж пластиковых штор",
      coverage: 1,
      documents: 5,
    });
    expect(clusters[0]!.examples).toHaveLength(2);
    expect(clusters[1]).toMatchObject({ heading: "Цены", coverage: 0.6, documents: 3 });
    expect(clusters.some((cluster) => cluster.heading === "Отзывы")).toBe(false);
  });

  it("поднимает порог покрытия и не отдаёт пустые заголовки", () => {
    const clusters = clusterHeadings(
      [
        { url: "u1", h2: ["Цены"] },
        { url: "u2", h2: ["Цены", "  "] },
      ],
      { minCoverage: 0.9 },
    );
    expect(clusters).toHaveLength(1);
    expect(clusters[0]!.lemmaKey).toBe("цен");
  });
});

describe("recommendedVolume", () => {
  it("берёт медиану TOP ±20%", () => {
    expect(recommendedVolume([1400, 1000, 1200])).toEqual({
      median: 1200,
      min: 960,
      max: 1440,
      documents: 3,
      tolerance: 0.2,
    });
  });

  it("без положительных объёмов возвращает null, а не ноль", () => {
    expect(recommendedVolume([])).toBeNull();
    expect(recommendedVolume([0, 0])).toBeNull();
  });
});

describe("collectHighlights", () => {
  it("склеивает подсветки без учёта регистра и ё", () => {
    const highlights = collectHighlights([
      { url: "https://a.test/", highlights: ["Окна ПВХ", "монтаж"] },
      { url: "https://b.test/", highlights: ["окна пвх", "Монтаж"] },
      { url: "https://c.test/", highlights: ["Ёлка"] },
    ]);

    expect(highlights).toEqual([
      { text: "монтаж", occurrences: 2, documents: 2 },
      { text: "Окна ПВХ", occurrences: 2, documents: 2 },
      { text: "Ёлка", occurrences: 1, documents: 1 },
    ]);
  });

  it("режет по limit и игнорирует пустые строки", () => {
    const highlights = collectHighlights(
      [{ url: "https://a.test/", highlights: ["", "  ", "первая", "вторая"] }],
      1,
    );
    expect(highlights).toHaveLength(1);
  });
});
