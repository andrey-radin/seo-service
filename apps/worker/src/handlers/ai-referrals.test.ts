import { describe, expect, it } from "vitest";
import type { MetrikaRefererRow } from "@seo/integrations";
import {
  AI_REFERRAL_SOURCES,
  aiSourceOf,
  buildAiReferralCsv,
  buildAiReferralReport,
} from "./ai-referrals";

const NOW = new Date("2026-12-18T10:00:00Z");

function row(referer: string, visits: number, users = visits): MetrikaRefererRow {
  return { referer, visits, users };
}

describe("aiSourceOf", () => {
  it("узнаёт ассистентов по домену и поддомену", () => {
    expect(aiSourceOf("https://chatgpt.com/c/1")?.id).toBe("chatgpt");
    expect(aiSourceOf("https://www.chatgpt.com/")?.id).toBe("chatgpt");
    expect(aiSourceOf("https://chat.openai.com/")?.id).toBe("chatgpt");
    expect(aiSourceOf("https://www.perplexity.ai/search")?.id).toBe("perplexity");
    expect(aiSourceOf("https://gemini.google.com/app")?.id).toBe("gemini");
    expect(aiSourceOf("https://alice.yandex.ru/chat")?.id).toBe("alisa");
    expect(aiSourceOf("https://claude.ai/new")?.id).toBe("claude");
  });

  it("не считает ИИ обычные сайты и мусор", () => {
    expect(aiSourceOf("https://google.com/search?q=x")).toBeNull();
    expect(aiSourceOf("https://example.com/")).toBeNull();
    expect(aiSourceOf("")).toBeNull();
    expect(aiSourceOf("not a url")).toBeNull();
    // Суффикс сравнивается по границе домена: chatgpt.com.evil.test не ChatGPT.
    expect(aiSourceOf("https://chatgpt.com.evil.test/")).toBeNull();
  });

  it("список источников уникален по id и хостам", () => {
    const ids = AI_REFERRAL_SOURCES.map((source) => source.id);
    expect(new Set(ids).size).toBe(ids.length);
    const hosts = AI_REFERRAL_SOURCES.flatMap((source) => [...source.hosts]);
    expect(new Set(hosts).size).toBe(hosts.length);
  });
});

describe("buildAiReferralReport", () => {
  it("агрегирует визиты по источникам и считает долю от referer-трафика", () => {
    const report = buildAiReferralReport(
      [
        row("https://chatgpt.com/c/1", 10),
        row("https://chat.openai.com/c/2", 4, 2),
        row("https://perplexity.ai/search", 6),
        row("https://example.com/blog", 20),
      ],
      { periodDays: 28, counterId: "123", now: () => NOW },
    );
    expect(report.status).toBe("ok");
    expect(report.counterId).toBe("123");
    expect(report.periodDays).toBe(28);
    expect(report.totals).toEqual({
      referralVisits: 40,
      aiVisits: 20,
      aiUsers: 18,
      aiShare: 0.5,
      sourcesMatched: 2,
    });
    expect(report.sources.map((source) => source.id)).toEqual(["chatgpt", "perplexity"]);
    expect(report.sources[0]).toMatchObject({ labelRu: "ChatGPT", visits: 14, users: 12, share: 0.35 });
    expect(report.sources[0]?.topReferers).toEqual([
      "https://chatgpt.com/c/1",
      "https://chat.openai.com/c/2",
    ]);
    expect(report.notes.join(" ")).toContain("по домену referer");
  });

  it("без счётчика честно unavailable, без источников — заметка", () => {
    const unavailable = buildAiReferralReport([], { periodDays: 7, now: () => NOW });
    expect(unavailable.status).toBe("unavailable");
    expect(unavailable.counterId).toBeNull();
    expect(unavailable.notes.join(" ")).toContain("счётчик Метрики не подключён");

    const empty = buildAiReferralReport([], { periodDays: 7, counterId: "1", now: () => NOW });
    expect(empty.status).toBe("ok");
    expect(empty.totals).toEqual({
      referralVisits: 0,
      aiVisits: 0,
      aiUsers: 0,
      aiShare: 0,
      sourcesMatched: 0,
    });
    expect(empty.notes.join(" ")).toContain("не вернула referer-источников");

    const noAi = buildAiReferralReport([row("https://example.com/", 3)], {
      periodDays: 7,
      counterId: "1",
      now: () => NOW,
    });
    expect(noAi.notes.join(" ")).toContain("переходов из ИИ-ассистентов за период не найдено");
  });

  it("CSV содержит заголовок и экранирует значения", () => {
    const report = buildAiReferralReport([row("https://chatgpt.com/a,b", 2)], {
      periodDays: 1,
      counterId: "1",
      now: () => NOW,
    });
    const csv = buildAiReferralCsv(report);
    expect(csv.split("\n")[0]).toBe("source,label,visits,users,share,top_referers");
    expect(csv).toContain('"https://chatgpt.com/a,b"');
  });
});
