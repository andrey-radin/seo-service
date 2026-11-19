/**
 * robots.txt (§11.2): парсинг групп User-agent, longest-match Allow/Disallow,
 * wildcard'ы `*` и `$`. Пустой `Disallow:` означает «всё разрешено».
 */

export interface RobotsRule {
  allow: boolean;
  /** Исходный шаблон (длина участвует в приоритете). */
  pattern: string;
  regex: RegExp;
}

export interface RobotsGroup {
  /** User-agent'ы группы в нижнем регистре. */
  agents: string[];
  rules: RobotsRule[];
  crawlDelayMs: number | null;
}

export interface RobotsFile {
  groups: RobotsGroup[];
  sitemaps: string[];
  raw: string;
}

const SPECIAL_CHARS = /[.*+?^${}()|[\]\\]/g;

function patternToRegex(pattern: string): RegExp {
  const anchoredEnd = pattern.endsWith("$");
  const body = anchoredEnd ? pattern.slice(0, -1) : pattern;
  let source = "";
  for (const char of body) {
    source += char === "*" ? ".*" : char.replace(SPECIAL_CHARS, "\\$&");
  }
  return new RegExp(`^${source}${anchoredEnd ? "$" : ""}`);
}

function makeRule(allow: boolean, pattern: string): RobotsRule {
  return { allow, pattern, regex: patternToRegex(pattern) };
}

export function parseRobots(text: string): RobotsFile {
  const groups: RobotsGroup[] = [];
  const sitemaps: string[] = [];
  let current: RobotsGroup | null = null;
  let previousWasAgent = false;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;
    const separator = line.indexOf(":");
    if (separator < 0) continue;
    const key = line.slice(0, separator).trim().toLowerCase();
    const value = line.slice(separator + 1).trim();

    if (key === "sitemap") {
      if (value) sitemaps.push(value);
      continue;
    }

    if (key === "user-agent") {
      if (!previousWasAgent || !current) {
        current = { agents: [], rules: [], crawlDelayMs: null };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      previousWasAgent = true;
      continue;
    }

    previousWasAgent = false;
    if (!current) continue;

    if (key === "disallow" || key === "allow") {
      // Пустое значение = «не ограничивает»: правило не добавляем.
      if (value) current.rules.push(makeRule(key === "allow", value));
    } else if (key === "crawl-delay") {
      const seconds = Number(value);
      if (Number.isFinite(seconds) && seconds >= 0) {
        current.crawlDelayMs = Math.round(seconds * 1000);
      }
    }
  }

  return { groups, sitemaps, raw: text };
}

/** Группа для нашего UA: самое длинное совпадение, иначе `*`. */
export function selectGroup(file: RobotsFile, userAgent: string): RobotsGroup | null {
  const ua = userAgent.toLowerCase();
  let best: RobotsGroup | null = null;
  let bestLength = 0;
  for (const group of file.groups) {
    for (const agent of group.agents) {
      if (agent === "*") continue;
      if (agent.length > bestLength && ua.includes(agent)) {
        best = group;
        bestLength = agent.length;
      }
    }
  }
  if (best) return best;
  return file.groups.find((group) => group.agents.includes("*")) ?? null;
}

/** path+query: robots-правила матчатся по пути, а не по полному URL. */
export function robotsPath(rawUrl: string): string {
  try {
    const url = new URL(rawUrl);
    return `${url.pathname}${url.search}`;
  } catch {
    return rawUrl;
  }
}

export function isAllowedByRobots(
  file: RobotsFile | null,
  rawUrl: string,
  userAgent: string,
): boolean {
  if (!file) return true;
  const group = selectGroup(file, userAgent);
  if (!group || group.rules.length === 0) return true;

  const path = robotsPath(rawUrl);
  let allowed = true;
  let bestLength = -1;
  for (const rule of group.rules) {
    if (!rule.regex.test(path)) continue;
    if (
      rule.pattern.length > bestLength ||
      (rule.pattern.length === bestLength && rule.allow)
    ) {
      allowed = rule.allow;
      bestLength = rule.pattern.length;
    }
  }
  return allowed;
}

export function robotsUrlFor(rawUrl: string): string {
  const url = new URL(rawUrl);
  return new URL("/robots.txt", url.origin).toString();
}
