import { describe, expect, it } from "vitest";
import { entryUrl, isUsablePrompt, profileFor } from "./engines";
import { summarizeSpot, type SpotCheckRow } from "./metrics";
import {
  clientDomainOf,
  countNeedle,
  detectFanout,
  extractSources,
  htmlToText,
  parseAnswer,
  parseNeuroAnswer,
} from "./parsers";
import type { NeuroEngine, NeuroLink, NeuroSnapshot } from "./types";

/** F-T2-18 §13.3: детерминированный разбор ответов, без симуляции. */

function snapshot(
  engine: NeuroEngine,
  overrides: Partial<NeuroSnapshot> = {},
): NeuroSnapshot {
  return {
    engine,
    finalUrl: "https://example.test/answer",
    html: "<html><body></body></html>",
    text: "",
    links: [],
    screenshotBase64: null,
    capturedAt: "2026-03-31T12:00:00.000Z",
    ...overrides,
  };
}

function link(href: string, text = ""): NeuroLink {
  return { href, text };
}

const CLIENT = { brand: "SEO-center", domain: "SEO-center", competitors: ["Аврора", "aurora.ru"] };

describe("engines", () => {
  it("подставляет промпт в точку входа", () => {
    expect(entryUrl("yandex", "окна под ключ")).toContain("text=%D0%BE%D0%BA%D0%BD%D0%B0");
    expect(entryUrl("google", "seo")).toBe("https://www.google.com/search?q=seo&hl=ru");
  });

  it("фильтрует негодные промпты", () => {
    expect(isUsablePrompt("  ")).toBe(false);
    expect(isUsablePrompt("ок")).toBe(false);
    expect(isUsablePrompt("пластиковые окна в Москве")).toBe(true);
    expect(isUsablePrompt("x".repeat(501))).toBe(false);
    // Кракозябры от битой кодировки (CP1251→?) не должны попадать в базу.
    expect(isUsablePrompt("????? ??????? ????? ????? ??? ???????? ?????")).toBe(false);
    expect(isUsablePrompt("??? ?????? ????????? ?????????? WOLF?")).toBe(false);
    expect(isUsablePrompt("Какой газовый котел лучше для частного дома?")).toBe(true);
  });

  it("профиль каждого движка знает свои домены и требование логина", () => {
    expect(profileFor("chatgpt").requiresLogin).toBe(true);
    expect(profileFor("google").ownDomains).toContain("google.com");
    expect(profileFor("yandex").promptSelector).toBeNull();
  });
});

describe("extractSources", () => {
  it("убирает собственные домены движка, дубли и якоря, нумерует с 1", () => {
    const sources = extractSources("perplexity", [
      link("https://www.perplexity.ai/search/abc", "Perplexity"),
      link("https://SEO-center/seo", "SEO-center"),
      link("https://SEO-center/seo#top", "Тот же URL с якорем"),
      link("https://habr.com/ru/articles/1", "Хабр"),
      link("mailto:hello@SEO-center", "Почта"),
      link("javascript:void(0)", "JS"),
    ]);
    expect(sources.map((source) => source.url)).toEqual([
      "https://seo-center/seo",
      "https://habr.com/ru/articles/1",
    ]);
    expect(sources[0]?.position).toBe(1);
    expect(sources[1]?.position).toBe(2);
    expect(sources[0]?.domain).toBe("seo-center");
  });
});

describe("countNeedle", () => {
  it("считает вхождения с границами слова, а не подстроки", () => {
    const mentions = countNeedle("SEO-center и ещё раз SEO-center. КомSEO-center — не в счёт.", "SEO-center");
    expect(mentions.count).toBe(2);
    expect(mentions.positions).toEqual([1, 22]);
  });

  it("не учитывает слишком короткие иголки", () => {
    expect(countNeedle("а и я", "я").count).toBe(0);
  });
});

describe("parseAnswer", () => {
  it("yandex: бренд упомянут, сайт в источниках на позиции 2", () => {
    const parsed = parseAnswer(
      "yandex",
      snapshot("yandex", {
        text: "SEO-center — агентство, которое делает SEO. Подробнее на SEO-center.",
        links: [
          link("https://yandex.ru/neuro", "Яндекс Нейро"),
          link("https://habr.com/ru/post/1", "Обзор рынка"),
          link("https://SEO-center/uslugi", "SEO-center: услуги"),
        ],
      }),
      CLIENT,
    );
    expect(parsed.status).toBe("ok");
    expect(parsed.mentions.brand.count).toBe(2);
    expect(parsed.siteCited).toBe(true);
    expect(parsed.siteSourcePosition).toBe(2);
    expect(parsed.sources).toHaveLength(2);
  });

  it("chatgpt: конкуренты считаются по бренду и домену", () => {
    const parsed = parseAnswer(
      "chatgpt",
      snapshot("chatgpt", {
        text: "Среди агентств выделяют Аврору и aurora.ru. SEO-center тоже упоминается.",
        links: [link("https://aurora.ru/", "Аврора"), link("https://openai.com/", "OpenAI")],
      }),
      CLIENT,
    );
    expect(parsed.status).toBe("ok");
    expect(parsed.mentions.competitors["Аврора"]?.count).toBe(1);
    expect(parsed.mentions.competitors["aurora.ru"]?.count).toBe(1);
    expect(parsed.mentions.brand.count).toBe(1);
    expect(parsed.siteCited).toBe(false);
    expect(parsed.siteSourcePosition).toBeNull();
  });

  it("perplexity: вытаскивает блок «Похожие вопросы» (experimental)", () => {
    const text = [
      "Perplexity даёт краткий ответ про окна.",
      "Люди также спрашивают",
      "Сколько стоят пластиковые окна в Москве?",
      "Какие окна лучше для квартиры?",
    ].join("\n");
    const parsed = parseAnswer("perplexity", snapshot("perplexity", { text }), CLIENT);
    expect(parsed.fanoutQueries).toEqual([
      "Сколько стоят пластиковые окна в Москве?",
      "Какие окна лучше для квартиры?",
    ]);
  });

  it("login-wall → login_required, а не пустой ответ", () => {
    const parsed = parseAnswer(
      "deepseek",
      snapshot("deepseek", {
        finalUrl: "https://chat.deepseek.com/sign_in",
        text: "Войдите в аккаунт, чтобы продолжить",
      }),
      CLIENT,
    );
    expect(parsed.status).toBe("login_required");
    expect(parsed.answerText).toBeNull();
    expect(parsed.sources).toEqual([]);
  });

  it("капча → captcha", () => {
    const parsed = parseAnswer(
      "google",
      snapshot("google", {
        finalUrl: "https://www.google.com/sorry/index",
        text: "Подтвердите, что вы не робот",
      }),
      CLIENT,
    );
    expect(parsed.status).toBe("captcha");
  });

  it("пустой контейнер → no_answer, метрики не выдумываются", () => {
    const parsed = parseAnswer("qwen", snapshot("qwen", { text: "" }), CLIENT);
    expect(parsed.status).toBe("no_answer");
    expect(parsed.mentions.brand.count).toBe(0);
    expect(parsed.siteCited).toBe(false);
  });

  it("текст берётся из html, если транспорт не отдал text", () => {
    const parsed = parseAnswer(
      "qwen",
      snapshot("qwen", {
        html: "<div class='markdown'>SEO-center делает SEO уже десять лет.</div>",
      }),
      CLIENT,
    );
    expect(parsed.status).toBe("ok");
    expect(parsed.mentions.brand.count).toBe(1);
  });
});

describe("parseNeuroAnswer", () => {
  it("ok сохраняет снимок, отказ — нет", () => {
    const ok = parseNeuroAnswer(
      "yandex",
      snapshot("yandex", { text: "SEO-center — агентство полного цикла." }),
      { ...CLIENT, promptText: "кто делает seo" },
    );
    expect(ok.snapshot).not.toBeNull();
    expect(ok.promptText).toBe("кто делает seo");

    const failed = parseNeuroAnswer(
      "yandex",
      snapshot("yandex", { text: "" }),
      { ...CLIENT, promptText: "кто делает seo" },
    );
    expect(failed.snapshot).toBeNull();
    expect(failed.status).toBe("no_answer");
  });
});

describe("htmlToText / clientDomainOf / detectFanout", () => {
  it("чистит разметку и сущности", () => {
    expect(htmlToText("<p>а &amp; б</p><script>x</script>")).toBe("а & б");
  });

  it("приводит домен клиента к registrable domain", () => {
    expect(clientDomainOf("https://www.SEO-center/uslugi")).toBe("www.seo-center");
    expect(clientDomainOf("SEO-center")).toBe("seo-center");
    expect(clientDomainOf("")).toBeNull();
  });

  it("без маркера fan-out ничего не придумывает", () => {
    expect(detectFanout("Обычный ответ без блока вопросов.")).toEqual([]);
  });
});

describe("summarizeSpot", () => {
  const rows: SpotCheckRow[] = [
    { engine: "yandex", status: "ok", brandMentioned: true, siteCited: true, siteSourcePosition: 2 },
    { engine: "yandex", status: "ok", brandMentioned: false, siteCited: false, siteSourcePosition: null },
    { engine: "chatgpt", status: "login_required", brandMentioned: false, siteCited: false, siteSourcePosition: null },
    { engine: "perplexity", status: "ok", brandMentioned: true, siteCited: true, siteSourcePosition: 4 },
  ];

  it("считает метрики только по ok-проверкам и раскладывает по движкам", () => {
    const summary = summarizeSpot(rows);
    expect(summary.checked).toBe(4);
    expect(summary.ok).toBe(3);
    expect(summary.mentionRate).toBeCloseTo(0.6667, 4);
    expect(summary.citationRate).toBeCloseTo(0.6667, 4);
    expect(summary.avgSourcePosition).toBe(3);
    expect(summary.perEngine.find((item) => item.engine === "yandex")?.mentionRate).toBe(0.5);
    expect(summary.notes.join(" ")).toMatch(/login_required=1/);
    expect(summary.notes.join(" ")).toMatch(/по нашим выборочным проверкам/);
  });

  it("без успешных проверок метрики «н/д», а не нули", () => {
    const summary = summarizeSpot([
      { engine: "qwen", status: "unavailable", brandMentioned: false, siteCited: false, siteSourcePosition: null },
    ]);
    expect(summary.mentionRate).toBeNull();
    expect(summary.citationRate).toBeNull();
    expect(summary.avgSourcePosition).toBeNull();
    expect(summary.notes.join(" ")).toMatch(/«н\/д»/);
  });
});
