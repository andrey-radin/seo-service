import { describe, expect, it } from "vitest";
import { parseRobots, type FetchResult } from "@seo/crawler";
import type { fetchPage } from "@seo/crawler";
import {
  auditAiBotAccess,
  emptyLlmsTxtReport,
  evaluateBots,
  llmsTxtCoverage,
  resolveBotList,
  validateLlmsTxt,
} from "./ai-bot-access";

type Loader = typeof fetchPage;

function result(url: string, body: string, status = 200): FetchResult {
  return {
    url,
    finalUrl: url,
    status,
    ok: status >= 200 && status < 300,
    depth: 0,
    headers: {},
    contentType: "text/plain",
    charset: "utf-8",
    body,
    bytes: Buffer.byteLength(body),
    truncated: false,
    ttfbMs: 1,
    redirects: [],
  };
}

interface Probe {
  url: string;
  userAgent?: string;
}

function loaderFor(
  pages: Record<string, string | null>,
  probes: Probe[] = [],
): Loader {
  return (async (url: string, options?: { userAgent?: string }) => {
    probes.push({ url, userAgent: options?.userAgent });
    const body = pages[url];
    if (body === undefined) throw new Error(`нет фикстуры для ${url}`);
    if (body === null) return result(url, "not found", 404);
    return result(url, body);
  }) as Loader;
}

const LLMS_TXT = [
  "# Site",
  "> Витрина тестового сайта.",
  "## Страницы",
  "- [Главная](https://site.test/)",
  "- [О нас](https://site.test/about)",
].join("\n");

describe("evaluateBots", () => {
  it("находит правило для конкретного бота и запрещает по нему", () => {
    const robots = parseRobots(
      ["User-agent: GPTBot", "Disallow: /", "", "User-agent: *", "Allow: /"].join("\n"),
    );
    const bots = evaluateBots(robots, ["GPTBot", "ClaudeBot"], "https://site.test/page");
    expect(bots).toEqual([
      { userAgent: "GPTBot", allowed: false, rule: { allow: false, pattern: "/" }, group: "specific" },
      { userAgent: "ClaudeBot", allowed: true, rule: { allow: true, pattern: "/" }, group: "wildcard" },
    ]);
  });

  it("без robots.txt все разрешены, но без выдуманного правила", () => {
    const bots = evaluateBots(null, ["GPTBot"], "https://site.test/");
    expect(bots[0]?.allowed).toBe(true);
    expect(bots[0]?.rule).toBeNull();
    expect(bots[0]?.group).toBe("none");
  });

  it("группа `*` без правил — решение не заявлено (rule null, группа wildcard)", () => {
    const robots = parseRobots(["User-agent: *", "Disallow:"].join("\n"));
    const bots = evaluateBots(robots, ["GPTBot"], "https://site.test/");
    expect(bots[0]).toMatchObject({ allowed: true, rule: null, group: "wildcard" });
  });

  it("правило `*` не матчит URL — разрешено по умолчанию, но политика известна", () => {
    const robots = parseRobots(["User-agent: *", "Disallow: /admin"].join("\n"));
    const bots = evaluateBots(robots, ["GPTBot"], "https://site.test/");
    expect(bots[0]).toMatchObject({ allowed: true, rule: null, group: "wildcard" });
  });
});

describe("validateLlmsTxt", () => {
  it("валидный файл: H1, сводка, ссылки, раздел", () => {
    const report = validateLlmsTxt(LLMS_TXT, Buffer.byteLength(LLMS_TXT));
    expect(report.valid).toBe(true);
    expect(report.found).toBe(true);
    expect(report.title).toBe("Site");
    expect(report.summary).toBe("Витрина тестового сайта.");
    expect(report.linkCount).toBe(2);
    expect(report.sectionCount).toBe(1);
    expect(report.issues).toEqual([]);
  });

  it("без H1 и ссылок — невалиден и объясняет почему", () => {
    const body = "Просто текст без разметки.";
    const report = validateLlmsTxt(body, Buffer.byteLength(body));
    expect(report.valid).toBe(false);
    expect(report.title).toBeNull();
    expect(report.issues).toContain("нет заголовка H1 (# Название)");
    expect(report.issues).toContain("нет markdown-ссылок на страницы");
  });

  it("файл, начинающийся не с H1, помечается как невалидный", () => {
    const body = ["Вступление.", "# Site", "- [Главная](https://site.test/)"].join("\n");
    const report = validateLlmsTxt(body, Buffer.byteLength(body));
    expect(report.valid).toBe(false);
    expect(report.issues).toContain("файл начинается не с H1");
  });

  it("превышение лимита размера — невалидно, честно про лимит", () => {
    const body = LLMS_TXT;
    const report = validateLlmsTxt(body, 200_000, 100_000);
    expect(report.valid).toBe(false);
    expect(report.issues.some((issue) => issue.includes("превышает лимит"))).toBe(true);
  });

  it("пустой отчёт используется, когда файла нет", () => {
    const report = emptyLlmsTxtReport(404);
    expect(report).toMatchObject({ found: false, status: 404, valid: false, bytes: 0 });
  });
});

describe("llmsTxtCoverage", () => {
  it("считает покрытие по путям и игнорирует хвостовой слэш", () => {
    const coverage = llmsTxtCoverage(LLMS_TXT, [
      "https://site.test/",
      "https://site.test/about/",
      "https://site.test/contact",
    ]);
    expect(coverage).toEqual({ crawlUrls: 3, listed: 2, missing: 1 });
  });

  it("битые URL краула не ломают расчёт", () => {
    const coverage = llmsTxtCoverage(LLMS_TXT, ["не-url", "https://site.test/about"]);
    expect(coverage.listed).toBe(1);
  });
});

describe("resolveBotList", () => {
  it("берёт справочник из БД, если он непустой", () => {
    expect(resolveBotList(["GPTBot", "ClaudeBot"], ["fallback"])).toEqual([
      "GPTBot",
      "ClaudeBot",
    ]);
  });

  it("падает на запасной список для не-массива и пустого массива", () => {
    expect(resolveBotList(null, ["fallback"])).toEqual(["fallback"]);
    expect(resolveBotList([], ["fallback"])).toEqual(["fallback"]);
  });
});

describe("auditAiBotAccess", () => {
  it("robots-решение по ботам + валидный llms.txt с покрытием", async () => {
    const probes: Probe[] = [];
    const loader = loaderFor(
      {
        "https://site.test/robots.txt": [
          "User-agent: GPTBot",
          "Disallow: /private",
          "",
          "User-agent: *",
          "Allow: /",
        ].join("\n"),
        "https://site.test/llms.txt": LLMS_TXT,
      },
      probes,
    );

    const report = await auditAiBotAccess(
      {
        url: "https://site.test/private/page",
        checkLlmsTxt: true,
        fetchWithBotUa: false,
        bots: ["GPTBot", "ClaudeBot"],
        crawlUrls: ["https://site.test/", "https://site.test/about", "https://site.test/contact"],
      },
      { loader, timeoutMs: 1000 },
    );

    expect(report.robotsFound).toBe(true);
    expect(report.bots.map((bot) => [bot.userAgent, bot.allowed])).toEqual([
      ["GPTBot", false],
      ["ClaudeBot", true],
    ]);
    expect(report.blockedCount).toBe(1);
    expect(report.allowedCount).toBe(1);
    expect(report.unknownCount).toBe(0);
    expect(report.llmsTxt).toMatchObject({
      found: true,
      status: 200,
      valid: true,
      linkCount: 2,
    });
    expect(report.llmsTxtCoverage).toEqual({ crawlUrls: 3, listed: 2, missing: 1 });
    // Без fetchWithBotUa пробных запросов нет.
    expect(probes.filter((probe) => probe.userAgent !== undefined)).toHaveLength(0);
  });

  it("нет robots.txt и нет llms.txt — отчёт не выдаёт их за найденные", async () => {
    const loader = loaderFor({
      "https://site.test/robots.txt": null,
      "https://site.test/llms.txt": null,
    });

    const report = await auditAiBotAccess(
      {
        url: "https://site.test/",
        checkLlmsTxt: true,
        fetchWithBotUa: false,
        bots: ["GPTBot"],
      },
      { loader, timeoutMs: 1000 },
    );

    expect(report.robotsFound).toBe(false);
    expect(report.bots[0]).toMatchObject({ allowed: true, rule: null });
    expect(report.unknownCount).toBe(1);
    expect(report.llmsTxt).toMatchObject({ found: false, status: 404, valid: false });
    expect(report.llmsTxtCoverage).toBeNull();
  });

  it("сеть упала на robots.txt — это не запрет, а отсутствие данных", async () => {
    const loader = (async (url: string) => {
      if (url.endsWith("/robots.txt")) throw new Error("ECONNREFUSED");
      return result(url, LLMS_TXT);
    }) as Loader;

    const report = await auditAiBotAccess(
      {
        url: "https://site.test/",
        checkLlmsTxt: true,
        fetchWithBotUa: false,
        bots: ["GPTBot"],
      },
      { loader, timeoutMs: 1000 },
    );

    expect(report.robotsFound).toBe(false);
    expect(report.bots[0]?.allowed).toBe(true);
    expect(report.llmsTxt?.found).toBe(true);
  });

  it("fetchWithBotUa шлёт запрос с UA каждого бота и фиксирует статус", async () => {
    const probes: Probe[] = [];
    const loader = loaderFor(
      {
        "https://site.test/robots.txt": ["User-agent: GPTBot", "Disallow: /"].join("\n"),
        "https://site.test/": "ok",
      },
      probes,
    );

    const report = await auditAiBotAccess(
      {
        url: "https://site.test/",
        checkLlmsTxt: false,
        fetchWithBotUa: true,
        bots: ["GPTBot", "ClaudeBot"],
      },
      { loader, timeoutMs: 1000 },
    );

    const uaProbes = probes.filter((probe) => probe.userAgent !== undefined);
    expect(uaProbes.map((probe) => probe.userAgent)).toEqual(["GPTBot", "ClaudeBot"]);
    expect(report.bots.map((bot) => bot.probeStatus)).toEqual([200, 200]);
    expect(report.llmsTxt).toBeNull();
  });

  it("ошибка пробного запроса записывается в probeError, а не роняет отчёт", async () => {
    const loader = (async (url: string, options?: { userAgent?: string }) => {
      if (url.endsWith("/robots.txt")) {
        return result(url, ["User-agent: *", "Allow: /"].join("\n"));
      }
      if (options?.userAgent) throw new Error("TLS handshake failed");
      return result(url, "ok");
    }) as Loader;

    const report = await auditAiBotAccess(
      {
        url: "https://site.test/",
        checkLlmsTxt: false,
        fetchWithBotUa: true,
        bots: ["GPTBot"],
      },
      { loader, timeoutMs: 1000 },
    );

    expect(report.bots[0]?.probeStatus).toBeNull();
    expect(report.bots[0]?.probeError).toBe("TLS handshake failed");
  });
});
