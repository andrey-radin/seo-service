import { describe, expect, it } from "vitest";
import { anchorsOf, extractNgramCandidates, type NgramDocument } from "./ngrams";

/** F-T2-10 (§17.8): n-граммы по леммам, порог страниц, минус-слова. */

function doc(url: string, extra: Omit<NgramDocument, "url"> = {}): NgramDocument {
  return { url, ...extra };
}

describe("extractNgramCandidates (§17.8)", () => {
  it("разные падежи дают один кандидат: ключ — последовательность лемм", () => {
    const candidates = extractNgramCandidates([
      doc("https://a.test/1", { title: "Установка окон" }),
      doc("https://a.test/2", { title: "Установку окон" }),
    ]);
    expect(candidates).toHaveLength(1);
    expect(candidates[0]?.lemmaKey).toBe("установк окон");
    expect(candidates[0]?.pageCount).toBe(2);
    expect(candidates[0]?.occurrences).toBe(2);
  });

  it("кандидат ниже порога страниц отбрасывается", () => {
    const pages = [
      doc("https://a.test/1", { title: "Монтаж окон" }),
      doc("https://a.test/2", { title: "Цены на профиль" }),
    ];
    // «монтаж окон» есть только на одной странице — это её заголовок, не тема сайта.
    expect(extractNgramCandidates(pages)).toHaveLength(0);
    expect(extractNgramCandidates(pages, { minPages: 1 }).map((row) => row.phrase)).toContain(
      "монтаж окон",
    );
  });

  it("порог страниц считается по страницам, а не по вхождениям", () => {
    const candidates = extractNgramCandidates([
      doc("https://a.test/1", {
        title: "Монтаж окон",
        h1: ["Монтаж окон"],
        anchors: ["Монтаж окон"],
      }),
      doc("https://a.test/2", { title: "Цены" }),
    ]);
    // Вхождений три, но страница одна — кандидата нет.
    expect(candidates.find((row) => row.lemmaKey === "монтаж окон")).toBeUndefined();

    const singlePage = extractNgramCandidates(
      [
        doc("https://a.test/1", {
          title: "Монтаж окон",
          h1: ["Монтаж окон"],
          anchors: ["Монтаж окон"],
        }),
        doc("https://a.test/2", { title: "Цены" }),
      ],
      { minPages: 1 },
    );
    const found = singlePage.find((row) => row.lemmaKey === "монтаж окон");
    expect(found?.pageCount).toBe(1);
    expect(found?.occurrences).toBe(3);
  });

  it("источники считаются отдельно: title, h1, анкоры", () => {
    const candidates = extractNgramCandidates([
      doc("https://a.test/1", {
        title: "Пластиковые окна",
        h1: ["Пластиковые окна"],
        anchors: ["Пластиковые окна"],
      }),
      doc("https://a.test/2", { title: "Пластиковые окна" }),
    ]);
    const found = candidates.find((row) => row.lemmaKey === "пластиков окн");
    expect(found?.pageCount).toBe(2);
    expect(found?.occurrences).toBe(4);
    expect(found?.sources).toEqual({ title: 2, h1: 1, anchor: 1 });
  });

  it("минус-слова фильтруют по леммам, а не по подстроке", () => {
    const pages = [
      doc("https://a.test/1", { title: "Заказать пластиковые окна" }),
      doc("https://a.test/2", { title: "Заказать пластиковые окна" }),
    ];
    expect(
      extractNgramCandidates(pages, { minusWords: ["заказать"] }).some((row) =>
        row.lemmaKey.includes("заказ"),
      ),
    ).toBe(false);
    // «пластиковых» — другая форма, но та же лемма: фильтр по лемме её ловит.
    expect(
      extractNgramCandidates(pages, { minusWords: ["пластиковых"] }).some((row) =>
        row.lemmaKey.includes("пластиков"),
      ),
    ).toBe(false);
  });

  it("служебные слова внутри фразы сохраняются, на краю — обрезаются", () => {
    const candidates = extractNgramCandidates(
      [
        doc("https://a.test/1", { title: "Окна под ключ" }),
        doc("https://a.test/2", { title: "Окна под ключ" }),
      ],
      { minPages: 1 },
    );
    const phrases = candidates.map((row) => row.phrase);
    // «окна под ключ» — живой запрос, его не надо калечить до «окна ключ».
    expect(phrases).toContain("окна под ключ");
    // А вот «под ключ» без левого контекста и «окна под» — обрывки.
    expect(phrases).not.toContain("под ключ");
    expect(phrases).not.toContain("окна под");
  });

  it("английские служебные слова на краю отбрасываются", () => {
    const candidates = extractNgramCandidates(
      [
        doc("https://a.test/1", { title: "Code of conduct" }),
        doc("https://a.test/2", { title: "Code of conduct" }),
      ],
      { minPages: 1 },
    );
    const phrases = candidates.map((row) => row.phrase);
    expect(phrases).toContain("code of conduct");
    expect(phrases).not.toContain("code of");
    expect(phrases).not.toContain("of conduct");
  });

  it("кандидат из одних цифр не попадает в ядро", () => {
    const candidates = extractNgramCandidates(
      [
        doc("https://a.test/1", { title: "PostgreSQL 15 16" }),
        doc("https://a.test/2", { title: "PostgreSQL 15 16" }),
      ],
      { minPages: 1 },
    );
    expect(candidates.some((row) => row.lemmaKey === "15 16")).toBe(false);
  });

  it("поверхностная форма — самый частый вариант написания", () => {
    const candidates = extractNgramCandidates([
      doc("https://a.test/1", { title: "Установка окон" }),
      doc("https://a.test/2", { title: "Установка окон" }),
      doc("https://a.test/3", { title: "Установку окон" }),
    ]);
    const found = candidates.find((row) => row.lemmaKey === "установк окон");
    expect(found?.phrase).toBe("установка окон");
    expect(found?.pageCount).toBe(3);
  });

  it("порядок: страницы → вхождения → алфавит", () => {
    const candidates = extractNgramCandidates([
      doc("https://a.test/1", { title: "Монтаж окон, установка окон" }),
      doc("https://a.test/2", { title: "Монтаж окон" }),
      doc("https://a.test/3", { title: "Профиль ПВХ" }),
      doc("https://a.test/4", { title: "Профиль ПВХ" }),
    ]);
    expect(candidates.map((row) => row.lemmaKey)).toEqual(["монтаж окон", "профил пвх"]);
  });

  it("limit ограничивает выдачу", () => {
    const pages = [
      doc("https://a.test/1", { title: "Монтаж окон профиль" }),
      doc("https://a.test/2", { title: "Монтаж окон профиль" }),
    ];
    expect(extractNgramCandidates(pages).length).toBeGreaterThan(1);
    expect(extractNgramCandidates(pages, { limit: 1 })).toHaveLength(1);
  });

  it("includeUnigrams добавляет однословные кандидаты", () => {
    const pages = [
      doc("https://a.test/1", { title: "Окна" }),
      doc("https://a.test/2", { title: "Окна" }),
    ];
    expect(extractNgramCandidates(pages)).toHaveLength(0);
    const withUnigrams = extractNgramCandidates(pages, { includeUnigrams: true });
    expect(withUnigrams.map((row) => row.lemmaKey)).toContain("окн");
  });

  it("пустой корпус — пустой список, без исключений", () => {
    expect(extractNgramCandidates([])).toEqual([]);
  });
});

describe("anchorsOf", () => {
  it("берёт текст ссылок и отбрасывает пустые/само-ссылки", () => {
    const anchors = anchorsOf(
      [
        { href: "https://a.test/1", text: "  " },
        { href: "https://a.test/1", text: "Пластиковые окна" },
        { href: "https://b.test/", text: "Другой сайт" },
      ],
      "https://a.test/1",
    );
    expect(anchors).toEqual(["Другой сайт"]);
  });
});
