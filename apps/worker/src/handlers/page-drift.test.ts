import { describe, expect, it } from "vitest";
import { diffLivePage, type DriftBaseline } from "./page-drift";

const baseline: DriftBaseline = {
  liveUrl: "https://example.com/blog/post",
  canonical: "https://example.com/blog/post",
  title: "Как выбрать котёл",
  description: "Гид по выбору",
  h1: ["Как выбрать котёл"],
  wordCount: 800,
  pageWordCount: 1200,
  verifiedAt: "2025-01-01T00:00:00.000Z",
};

const current = {
  status: 200,
  title: "Как выбрать котёл",
  description: "Гид по выбору",
  canonical: "https://example.com/blog/post",
  h1: ["Как выбрать котёл"],
  wordCount: 1200,
  noindex: false,
};

describe("diffLivePage", () => {
  it("не находит изменений при совпадении", () => {
    expect(diffLivePage(baseline, current)).toEqual([]);
  });

  it("игнорирует регистр и пробелы в title", () => {
    expect(diffLivePage(baseline, { ...current, title: "  как   ВЫБРАТЬ котёл " })).toEqual([]);
  });

  it("фиксирует смену title", () => {
    const changes = diffLivePage(baseline, { ...current, title: "Другой заголовок" });
    expect(changes).toEqual([{ field: "title", was: "Как выбрать котёл", now: "Другой заголовок" }]);
  });

  it("игнорирует trailing slash и hash в canonical", () => {
    expect(
      diffLivePage(baseline, { ...current, canonical: "https://EXAMPLE.com/blog/post/#section" }),
    ).toEqual([]);
  });

  it("фиксирует смену canonical", () => {
    const changes = diffLivePage(baseline, { ...current, canonical: "https://example.com/other" });
    expect(changes[0]?.field).toBe("canonical");
  });

  it("игнорирует дрейф объёма в пределах 20%", () => {
    expect(diffLivePage(baseline, { ...current, wordCount: 1100 })).toEqual([]);
  });

  it("фиксирует дрейф объёма больше 20%", () => {
    const changes = diffLivePage(baseline, { ...current, wordCount: 1500 });
    expect(changes).toEqual([{ field: "word_count", was: "1200", now: "1500" }]);
  });

  it("фиксирует появление noindex", () => {
    const changes = diffLivePage(baseline, { ...current, noindex: true });
    expect(changes).toEqual([{ field: "noindex", was: "index", now: "noindex" }]);
  });

  it("при не-2xx возвращает только status", () => {
    const changes = diffLivePage(baseline, { ...current, status: 404, title: "X" });
    expect(changes).toEqual([{ field: "status", was: "200", now: "404" }]);
  });
});
