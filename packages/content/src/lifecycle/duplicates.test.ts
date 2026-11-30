import { describe, expect, it } from "vitest";
import { auditNearDuplicate, articlePlainText, mainContainment, shingleJaccard, titleSimilarity } from "./duplicates";

const BODY = "один два три четыре пять шесть семь восемь девять десять одиннадцать двенадцать тринадцать четырнадцать пятнадцать шестнадцать";

describe("near duplicate detection", () => {
  it("совпадающий main даёт containment 1 и блокирующий match", () => {
    const matches = auditNearDuplicate(
      { id: "new", url: "/new", title: "Новая статья", mainText: BODY },
      [{ id: "old", url: "/old", title: "Старая статья", mainText: BODY }],
    );
    expect(mainContainment(BODY, BODY)).toBe(1);
    expect(matches).toHaveLength(1);
    expect(matches[0]?.reasons).toContain("main_5gram_containment>=0.45");
  });

  it("не блокирует короткую или отличающуюся статью", () => {
    const matches = auditNearDuplicate(
      { id: "new", url: "/new", title: "Как выбрать CRM", mainText: BODY },
      [
        { id: "short", url: "/short", title: "Короткая заметка", mainText: "один два" },
        { id: "other", url: "/other", title: "Ремонт квартиры", mainText: "ремонт стен пола потолка дверей окон мебели сантехники электрики" },
      ],
    );
    expect(matches).toEqual([]);
  });

  it("не сравнивает noindex и redirected страницы", () => {
    const source = { id: "new", url: "/new", title: BODY, mainText: BODY };
    expect(auditNearDuplicate(source, [{ ...source, id: "noindex", noindex: true }])).toEqual([]);
    expect(auditNearDuplicate(source, [{ ...source, id: "redirect", redirected: true }])).toEqual([]);
  });

  it("включает containment ровно 0.45 в блокирующий match", () => {
    const source = Array.from({ length: 24 }, (_, index) => `w${index}`).join(" ");
    const candidate = Array.from({ length: 13 }, (_, index) => `w${index}`).join(" ");
    // 24 слова дают 20 пятиграмм; первые 13 слов сохраняют ровно 9.
    expect(mainContainment(source, candidate)).toBe(0.45);
    const matches = auditNearDuplicate(
      { id: "new", url: "/new", title: "Другая тема", mainText: source },
      [{ id: "old", url: "/old", title: "Старая тема", mainText: candidate }],
    );
    expect(matches[0]?.containment).toBe(0.45);
    expect(matches[0]?.reasons).toContain("main_5gram_containment>=0.45");
  });

  it("сохраняет видимую последовательность FAQ для live-проверки", () => {
    expect(articlePlainText({
      title: "Заголовок",
      intro: "Вступление",
      sections: [{ heading: "Раздел", paragraphs: ["Текст"], bullets: [] }],
      faq: [{ question: "Вопрос", answer: "Ответ" }],
    }).split("\n")).toEqual(["Заголовок", "Вступление", "Раздел", "Текст", "FAQ", "Вопрос", "Ответ"]);
  });

  it("считает title/body similarity независимо", () => {
    expect(titleSimilarity("SEO продвижение", "SEO продвижение")).toBe(1);
    expect(shingleJaccard(BODY, BODY)).toBe(1);
    expect(shingleJaccard("", "")).toBe(1);
    expect(shingleJaccard("", BODY)).toBe(0);
  });
});
