import {
  parseRobots,
  robotsDecision,
  robotsUrlFor,
  type RobotsFile,
  type RobotsGroupKind,
} from "@seo/crawler";
import type { fetchPage } from "@seo/crawler";

/**
 * F-T1-16 «Доступность сайта для нейроботов»: robots-политика для AI-ботов
 * и валидация llms.txt. Результат run-scoped → runs.manifest.aiBotAccess.
 *
 * Честность: бот, не упомянутый в robots.txt, получает группу `*`, если она есть
 * (так работает стандарт), и только при её отсутствии считается `unknown` —
 * «политика не заявлена». Разрешение по умолчанию не выдаётся за явное правило.
 */

export interface BotRuleRef {
  allow: boolean;
  pattern: string;
}

export interface BotDecision {
  userAgent: string;
  allowed: boolean;
  /** Правило robots.txt, определившее решение; null — правило не применялось. */
  rule: BotRuleRef | null;
  /** Группа, по которой принято решение: своя у бота, `*` или никакой. */
  group: RobotsGroupKind;
  /** Статус ответа на пробный GET с UA бота (только при fetchWithBotUa). */
  probeStatus?: number | null;
  probeError?: string | null;
}

export interface LlmsTxtReport {
  found: boolean;
  status: number | null;
  bytes: number;
  valid: boolean;
  title: string | null;
  summary: string | null;
  linkCount: number;
  sectionCount: number;
  issues: string[];
}

export interface LlmsTxtCoverage {
  crawlUrls: number;
  listed: number;
  missing: number;
}

export interface AiBotAccessReport {
  origin: string;
  robotsUrl: string;
  robotsFound: boolean;
  checkedAt: string;
  bots: BotDecision[];
  allowedCount: number;
  blockedCount: number;
  unknownCount: number;
  llmsTxt: LlmsTxtReport | null;
  llmsTxtCoverage: LlmsTxtCoverage | null;
}

export interface AiBotAccessOptions {
  /** Инъекция загрузчика (тесты); по умолчанию реальный fetch с SSRF. */
  fetchPageImpl?: typeof fetchPage;
  /** Лимит размера llms.txt (thresholds.llmsTxtMaxBytes). */
  llmsTxtMaxBytes?: number;
  timeoutMs?: number;
}

const DEFAULT_LLMS_TXT_MAX_BYTES = 100_000;

/** Оценка robots.txt для каждого бота: правило + решение. */
export function evaluateBots(
  robots: RobotsFile | null,
  bots: readonly string[],
  targetUrl: string,
): BotDecision[] {
  return bots.map((userAgent) => {
    const decision = robotsDecision(robots, targetUrl, userAgent);
    return {
      userAgent,
      allowed: decision.allowed,
      rule: decision.rule ? { allow: decision.rule.allow, pattern: decision.rule.pattern } : null,
      group: decision.group,
    };
  });
}

function firstMeaningful(lines: readonly string[]): string | null {
  for (const line of lines) {
    if (line.trim().length > 0) return line;
  }
  return null;
}

/** Валидация llms.txt по llmstxt.org: H1, опц. blockquote-сводка, ссылки. */
export function validateLlmsTxt(
  body: string,
  bytes: number,
  maxBytes = DEFAULT_LLMS_TXT_MAX_BYTES,
): LlmsTxtReport {
  const lines = body.split(/\r?\n/);
  const issues: string[] = [];

  const heading = lines.find((line) => /^#\s+\S/.test(line));
  const title = heading ? heading.replace(/^#\s+/, "").trim() : null;
  if (!title) issues.push("нет заголовка H1 (# Название)");

  const firstContent = firstMeaningful(lines);
  const summaryLine = lines.find((line) => /^>\s*\S/.test(line));
  const summary = summaryLine ? summaryLine.replace(/^>\s*/, "").trim() : null;
  if (!summary) issues.push("нет сводки-описания (> …)");
  if (firstContent && !/^#\s/.test(firstContent)) {
    issues.push("файл начинается не с H1");
  }

  const linkCount = [...body.matchAll(/\[[^\]]*\]\(\s*(?:https?:)?\/\//g)].length;
  const sectionCount = lines.filter((line) => /^##\s+\S/.test(line)).length;
  if (linkCount === 0) issues.push("нет markdown-ссылок на страницы");

  if (bytes > maxBytes) {
    issues.push(`размер ${bytes} Б превышает лимит ${maxBytes} Б`);
  }

  const valid =
    title !== null &&
    linkCount > 0 &&
    bytes <= maxBytes &&
    (!firstContent || /^#\s/.test(firstContent));

  return {
    found: true,
    status: null,
    bytes,
    valid,
    title,
    summary,
    linkCount,
    sectionCount,
    issues,
  };
}

export function emptyLlmsTxtReport(status: number | null): LlmsTxtReport {
  return {
    found: false,
    status,
    bytes: 0,
    valid: false,
    title: null,
    summary: null,
    linkCount: 0,
    sectionCount: 0,
    issues: ["llms.txt не найден"],
  };
}

/** Покрытие: сколько URL краула перечислено в llms.txt. */
export function llmsTxtCoverage(
  body: string,
  crawlUrls: readonly string[],
): LlmsTxtCoverage {
  const listed = new Set<string>();
  for (const match of body.matchAll(/\]\(\s*([^)\s]+)\s*\)/g)) {
    const href = match[1];
    if (!href) continue;
    try {
      const url = new URL(href, "https://placeholder.invalid");
      listed.add(url.pathname.replace(/\/+$/, "") || "/");
    } catch {
      continue;
    }
  }

  let covered = 0;
  for (const raw of crawlUrls) {
    let path: string;
    try {
      path = new URL(raw).pathname.replace(/\/+$/, "") || "/";
    } catch {
      continue;
    }
    if (listed.has(path)) covered += 1;
  }
  return {
    crawlUrls: crawlUrls.length,
    listed: covered,
    missing: Math.max(0, crawlUrls.length - covered),
  };
}

export interface AiBotAccessInput {
  url: string;
  checkLlmsTxt: boolean;
  fetchWithBotUa: boolean;
  bots: readonly string[];
  /** URL краула для расчёта покрытия llms.txt (если аудит уже был). */
  crawlUrls?: readonly string[];
  llmsTxtMaxBytes?: number;
}

export interface AiBotAccessDeps {
  loader: typeof fetchPage;
  timeoutMs: number;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function auditAiBotAccess(
  input: AiBotAccessInput,
  deps: AiBotAccessDeps,
): Promise<AiBotAccessReport> {
  const origin = new URL(input.url).origin;
  const robotsUrl = robotsUrlFor(input.url);
  const timeoutMs = deps.timeoutMs;

  let robots: RobotsFile | null = null;
  let robotsFound = false;
  try {
    const robotsPage = await deps.loader(robotsUrl, { timeoutMs, maxBytes: 512 * 1024 });
    if (robotsPage.ok) {
      robots = parseRobots(robotsPage.body);
      robotsFound = true;
    }
  } catch {
    // Нет robots.txt = ограничений не заявлено; отчёт это фиксирует.
    robots = null;
  }

  const bots = evaluateBots(robots, input.bots, input.url);

  if (input.fetchWithBotUa) {
    for (const bot of bots) {
      try {
        const page = await deps.loader(input.url, {
          timeoutMs,
          userAgent: bot.userAgent,
        });
        bot.probeStatus = page.status;
        bot.probeError = null;
      } catch (error) {
        bot.probeStatus = null;
        bot.probeError = errorText(error);
      }
    }
  }

  let llmsTxt: LlmsTxtReport | null = null;
  let coverage: LlmsTxtCoverage | null = null;
  if (input.checkLlmsTxt) {
    const llmsUrl = new URL("/llms.txt", origin).toString();
    try {
      const page = await deps.loader(llmsUrl, { timeoutMs, maxBytes: 2 * 1024 * 1024 });
      if (page.ok) {
        llmsTxt = validateLlmsTxt(page.body, page.bytes, input.llmsTxtMaxBytes);
        llmsTxt.status = page.status;
        if (input.crawlUrls && input.crawlUrls.length > 0) {
          coverage = llmsTxtCoverage(page.body, input.crawlUrls);
        }
      } else {
        llmsTxt = emptyLlmsTxtReport(page.status);
      }
    } catch (error) {
      llmsTxt = emptyLlmsTxtReport(null);
      llmsTxt.issues.push(errorText(error));
    }
  }

  const blocked = bots.filter((bot) => !bot.allowed).length;
  const unknown = bots.filter((bot) => bot.group === "none").length;

  return {
    origin,
    robotsUrl,
    robotsFound,
    checkedAt: new Date().toISOString(),
    bots,
    allowedCount: bots.length - blocked,
    blockedCount: blocked,
    unknownCount: unknown,
    llmsTxt,
    llmsTxtCoverage: coverage,
  };
}

export function resolveBotList(entries: unknown, fallback: readonly string[]): readonly string[] {
  if (!Array.isArray(entries)) return fallback;
  const bots = entries.filter((entry): entry is string => typeof entry === "string" && entry.length > 0);
  return bots.length > 0 ? bots : fallback;
}
