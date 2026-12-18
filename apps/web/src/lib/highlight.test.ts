import { describe, expect, it } from "vitest";
import { splitHighlights } from "./highlight";

describe("splitHighlights", () => {
  it("размечает бренд и конкурентов без учёта регистра", () => {
    const segments = splitHighlights("Acme и СберБанк лучше, чем acme solo", [
      { text: "Acme", tone: "brand" },
      { text: "СберБанк", tone: "competitor" },
    ]);
    expect(segments).toEqual([
      { text: "Acme", tone: "brand" },
      { text: " и ", tone: null },
      { text: "СберБанк", tone: "competitor" },
      { text: " лучше, чем ", tone: null },
      { text: "acme", tone: "brand" },
      { text: " solo", tone: null },
    ]);
  });

  it("длинный термин приоритетнее короткого", () => {
    const segments = splitHighlights("Гео-Строй и Гео", [
      { text: "Гео", tone: "brand" },
      { text: "Гео-Строй", tone: "competitor" },
    ]);
    expect(segments[0]).toEqual({ text: "Гео-Строй", tone: "competitor" });
  });

  it("спецсимволы не ломают регулярку, короткие термины игнорируются", () => {
    const segments = splitHighlights("Цена 10$ (акция)", [
      { text: "$", tone: "brand" },
      { text: "10$", tone: "brand" },
      { text: "(акция)", tone: "competitor" },
    ]);
    expect(segments).toEqual([
      { text: "Цена ", tone: null },
      { text: "10$", tone: "brand" },
      { text: " ", tone: null },
      { text: "(акция)", tone: "competitor" },
    ]);
  });

  it("пустой текст и отсутствие терминов", () => {
    expect(splitHighlights("", [{ text: "Acme", tone: "brand" }])).toEqual([]);
    expect(splitHighlights("просто текст", [])).toEqual([{ text: "просто текст", tone: null }]);
  });
});
