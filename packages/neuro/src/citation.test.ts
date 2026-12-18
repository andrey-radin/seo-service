import { describe, expect, it } from "vitest";
import { CANARY_QUERY, DRIFT_THRESHOLD_PERCENT, compareStructure } from "./canary";
import { citationQualityFromLlmScore, heuristicCitationQuality, intentMentionRate } from "./citation";
import type { NeuroSource } from "./types";

describe("citation quality (патч v3.8.1 §2)", () => {
  const source = (domain: string, position: number): NeuroSource => ({
    url: `https://${domain}/page`,
    domain,
    title: null,
    position,
  });

  it("первый источник с развёрнутым ответом — primary_source", () => {
    const quality = heuristicCitationQuality({
      siteDomain: "SEO-center",
      sources: [source("SEO-center", 1), source("aurora.ru", 2)],
      answerText: "T".repeat(500),
    });
    expect(quality).toBe("primary_source");
  });

  it("в списке из 3+ источников — listed_among_others", () => {
    const quality = heuristicCitationQuality({
      siteDomain: "SEO-center",
      sources: [source("aurora.ru", 1), source("other.ru", 2), source("SEO-center", 3)],
      answerText: "короткий ответ",
    });
    expect(quality).toBe("listed_among_others");
  });

  it("упоминание домена без ссылки — passing_mention", () => {
    const quality = heuristicCitationQuality({
      siteDomain: "SEO-center",
      sources: [source("aurora.ru", 1)],
      answerText: "подробный ответ про SEO-center и других подрядчиков",
    });
    expect(quality).toBe("passing_mention");
  });

  it("ни ссылок, ни упоминаний — unknown", () => {
    expect(
      heuristicCitationQuality({ siteDomain: "SEO-center", sources: [], answerText: "ничего" }),
    ).toBe("unknown");
  });

  it("маппинг LLM-оценки 1..4 в enum", () => {
    expect(citationQualityFromLlmScore(1)).toBe("primary_source");
    expect(citationQualityFromLlmScore(2)).toBe("listed_among_others");
    expect(citationQualityFromLlmScore(3)).toBe("passing_mention");
    expect(citationQualityFromLlmScore(4)).toBe("negative");
    expect(citationQualityFromLlmScore("2")).toBe("listed_among_others");
    expect(citationQualityFromLlmScore(99)).toBe("unknown");
  });

  it("intent_mention_rate: доля ok-вариаций с брендом", () => {
    const rows = [
      { status: "ok", brandMentioned: true },
      { status: "ok", brandMentioned: false },
      { status: "ok", brandMentioned: true },
      { status: "captcha", brandMentioned: false },
    ];
    expect(intentMentionRate(rows)).toBe(0.6667);
    expect(intentMentionRate([{ status: "captcha", brandMentioned: false }])).toBeNull();
    expect(intentMentionRate([])).toBeNull();
  });
});

describe("parser canary (патч v3.8.1 §4)", () => {
  it("структура в пределах golden — drifted=false", () => {
    const diff = compareStructure("chatgpt", {
      hasAnswer: true,
      hasSources: true,
      sourceCount: 4,
      answerLength: 1250,
      blockCount: 4,
    });
    expect(diff.drifted).toBe(false);
    expect(diff.driftPercent).toBeLessThanOrEqual(DRIFT_THRESHOLD_PERCENT);
  });

  it("пропал блок источников — drifted немедленно", () => {
    const diff = compareStructure("perplexity", {
      hasAnswer: true,
      hasSources: false,
      sourceCount: 0,
      answerLength: 1400,
      blockCount: 5,
    });
    expect(diff.drifted).toBe(true);
    expect(diff.deviations.hasSources).toBeDefined();
  });

  it("длина ответа упала больше чем на порог — drifted", () => {
    const diff = compareStructure("chatgpt", {
      hasAnswer: true,
      hasSources: true,
      sourceCount: 4,
      answerLength: 300, // golden 1200 → отклонение 75%
      blockCount: 4,
    });
    expect(diff.drifted).toBe(true);
    expect(diff.deviations.answerLength).toEqual([1200, 300]);
  });

  it("пустой ответ — drifted, canary-запрос зафиксирован", () => {
    const diff = compareStructure("yandex", {
      hasAnswer: false,
      hasSources: true,
      sourceCount: 3,
      answerLength: 900,
      blockCount: 3,
    });
    expect(diff.drifted).toBe(true);
    expect(CANARY_QUERY).toBe("столица Франции");
  });
});
