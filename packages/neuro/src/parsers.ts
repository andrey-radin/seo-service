import { lemmatizePhrase, normalizeHostname, registrableDomain } from "@seo/shared";
import { profileFor } from "./engines";
import type {
  BrandMention,
  NeuroCheckInput,
  NeuroCheckResult,
  NeuroCheckStatus,
  NeuroEngine,
  NeuroLink,
  NeuroMentions,
  NeuroSnapshot,
  NeuroSource,
} from "./types";

/**
 * §13.3: детерминированное извлечение — sources, brand/domain mentions,
 * competitor mentions, fanout. LLM здесь не участвует: упоминание либо есть в
 * тексте ответа, либо его нет (§28.8 — не симулировать нейро-упоминания).
 */

const MAX_SOURCES = 50;
const MAX_FANOUT = 8;

export function htmlToText(html: string): string {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, " ")
    .trim();
}

/** Нормализация для сравнения: регистр, ё→е, схлопнутые пробелы. */
export function normalizeForMatch(value: string): string {
  return value.toLowerCase().replace(/ё/g, "е").replace(/\s+/g, " ").trim();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isDomainNeedle(value: string): boolean {
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(value.trim());
}

/**
 * Вхождений иголки в стоге с границами слова и словоформами: «Аврора» и
 * «Аврору» — одно упоминание. Для доменов (`aurora.ru`) сравнение строковое,
 * лемматизация к ним не применяется. Без границ «мтс» находился бы внутри
 * «комтс», а это уже не упоминание бренда.
 */
export function countNeedle(haystack: string, needle: string): BrandMention {
  const target = needle.trim();
  if (target.length < 2) return { count: 0, positions: [] };
  const text = haystack.slice(0, 50_000);

  if (isDomainNeedle(target)) {
    const pattern = new RegExp(
      `(?<![\\p{L}\\p{N}])${escapeRegExp(normalizeForMatch(target))}(?![\\p{L}\\p{N}])`,
      "gu",
    );
    const positions: number[] = [];
    for (const match of normalizeForMatch(text).matchAll(pattern)) {
      positions.push((match.index ?? 0) + 1);
    }
    return { count: positions.length, positions };
  }

  const needleLemmas = lemmatizePhrase(target).lemmas;
  if (needleLemmas.length === 0) return { count: 0, positions: [] };

  const tokens: Array<{ index: number; lemma: string }> = [];
  for (const match of text.matchAll(/[\p{L}\p{N}][\p{L}\p{N}-]*/gu)) {
    const token = match[0];
    tokens.push({
      index: match.index ?? 0,
      lemma: lemmatizePhrase(token).lemmas[0] ?? token.toLowerCase(),
    });
  }

  const positions: number[] = [];
  const span = needleLemmas.length;
  for (let start = 0; start + span <= tokens.length; start += 1) {
    let matched = true;
    for (let offset = 0; offset < span; offset += 1) {
      if (tokens[start + offset]?.lemma !== needleLemmas[offset]) {
        matched = false;
        break;
      }
    }
    if (!matched) continue;
    positions.push((tokens[start]?.index ?? 0) + 1);
    start += span - 1;
  }
  return { count: positions.length, positions };
}

function domainOfUrl(rawUrl: string): string | null {
  try {
    const host = normalizeHostname(new URL(rawUrl).hostname);
    return registrableDomain(host) ?? host;
  } catch {
    return null;
  }
}

function isOwnDomain(domain: string | null, ownDomains: readonly string[]): boolean {
  if (domain === null) return false;
  return ownDomains.some((own) => domain === own || domain.endsWith(`.${own}`));
}

function canonicalUrl(rawUrl: string): string | null {
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    url.hash = "";
    return url.toString();
  } catch {
    return null;
  }
}

/** Домен клиента из строки вида `example.com` или `https://example.com/page`. */
export function clientDomainOf(value: string): string | null {
  const raw = value.trim();
  if (raw.length === 0) return null;
  const candidate = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  return domainOfUrl(candidate);
}

export function extractSources(
  engine: NeuroEngine,
  links: readonly NeuroLink[],
  extraOwnDomains: readonly string[] = [],
): NeuroSource[] {
  const ownDomains = [...profileFor(engine).ownDomains, ...extraOwnDomains];
  const seen = new Set<string>();
  const sources: NeuroSource[] = [];
  for (const link of links) {
    const url = canonicalUrl(link.href);
    if (url === null || seen.has(url)) continue;
    const domain = domainOfUrl(url);
    if (isOwnDomain(domain, ownDomains)) continue;
    seen.add(url);
    sources.push({
      url,
      domain,
      title: link.text.trim() || null,
      position: sources.length + 1,
    });
    if (sources.length >= MAX_SOURCES) break;
  }
  return sources;
}

/** Блок «Похожие вопросы / People also ask» — experimental (§13.3). */
export function detectFanout(text: string): string[] {
  const normalized = normalizeForMatch(text);
  const markers = ["люди также спрашивают", "похожие вопросы", "people also ask", "related questions"];
  const markerIndex = markers
    .map((marker) => normalized.indexOf(marker))
    .filter((index) => index >= 0)
    .sort((left, right) => left - right)[0];
  if (markerIndex === undefined) return [];

  const tail = text.slice(markerIndex).split(/\n+/);
  const queries: string[] = [];
  for (const line of tail.slice(1)) {
    const candidate = line.trim().replace(/\s+/g, " ");
    if (candidate.length < 10 || candidate.length > 200) continue;
    if (candidate.endsWith("?") || candidate.endsWith("？")) {
      queries.push(candidate);
    } else if (queries.length === 0) {
      continue;
    }
    if (queries.length >= MAX_FANOUT) break;
  }
  return queries;
}

function detectMarker(text: string, markers: readonly string[]): boolean {
  const normalized = normalizeForMatch(text);
  return markers.some((marker) => normalized.includes(normalizeForMatch(marker)));
}

function looksLikeLoginUrl(finalUrl: string): boolean {
  return /\/(login|signin|sign-in|auth|account)\b/i.test(finalUrl);
}

function looksLikeCaptchaUrl(finalUrl: string): boolean {
  return /\/(sorry|captcha|challenge)\b/i.test(finalUrl);
}

function emptyMentions(): NeuroMentions {
  return { brand: { count: 0, positions: [] }, domain: { count: 0, positions: [] }, competitors: {} };
}

export interface ParseAnswerResult {
  status: NeuroCheckStatus;
  reason: string | null;
  answerText: string | null;
  sources: NeuroSource[];
  mentions: NeuroMentions;
  fanoutQueries: string[];
  siteCited: boolean;
  siteSourcePosition: number | null;
}

/**
 * Разбор снимка ответа. Статус `ok` ставится только при содержательном тексте:
 * пустой контейнер — это `no_answer`, а не «бренд не упомянут».
 */
export function parseAnswer(
  engine: NeuroEngine,
  snapshot: NeuroSnapshot,
  input: Pick<NeuroCheckInput, "brand" | "domain" | "competitors">,
): ParseAnswerResult {
  const profile = profileFor(engine);
  const visibleText = snapshot.text.trim() || htmlToText(snapshot.html);
  const answerText = visibleText.length >= 20 ? visibleText : null;

  // Маркеры проверяются и при непустом тексте, но с оговоркой по длине:
  // «Войти» в футере нормальной страницы — не login-wall, а страница входа
  // почти всегда короткая. Капча — отдельно: она может быть и длинной.
  const captchaSeen =
    looksLikeCaptchaUrl(snapshot.finalUrl) ||
    detectMarker(`${visibleText} ${snapshot.finalUrl}`, profile.captchaMarkers);
  if (captchaSeen && (answerText === null || visibleText.length < 400)) {
    return {
      status: "captcha",
      reason: "движок показал капчу вместо ответа",
      answerText: null,
      sources: [],
      mentions: emptyMentions(),
      fanoutQueries: [],
      siteCited: false,
      siteSourcePosition: null,
    };
  }

  const loginSeen =
    looksLikeLoginUrl(snapshot.finalUrl) || detectMarker(visibleText, profile.loginMarkers);
  if (loginSeen && (answerText === null || visibleText.length < 200)) {
    return {
      status: "login_required",
      reason: "движок требует входа в аккаунт",
      answerText: null,
      sources: [],
      mentions: emptyMentions(),
      fanoutQueries: [],
      siteCited: false,
      siteSourcePosition: null,
    };
  }

  if (answerText === null) {
    return {
      status: "no_answer",
      reason: "контейнер ответа пуст — ответа нет",
      answerText: null,
      sources: [],
      mentions: emptyMentions(),
      fanoutQueries: [],
      siteCited: false,
      siteSourcePosition: null,
    };
  }

  const sources = extractSources(engine, snapshot.links);
  const clientDomain = clientDomainOf(input.domain);
  const siteSource = sources.find(
    (source) => source.domain !== null && source.domain === clientDomain,
  );

  const competitors: Record<string, BrandMention> = {};
  for (const competitor of input.competitors) {
    const needle = competitor.trim();
    if (needle.length < 2) continue;
    competitors[needle] = countNeedle(answerText, needle);
  }

  return {
    status: "ok",
    reason: null,
    answerText,
    sources,
    mentions: {
      brand: countNeedle(answerText, input.brand),
      domain: countNeedle(answerText, input.domain),
      competitors,
    },
    fanoutQueries: detectFanout(answerText),
    siteCited: siteSource !== undefined,
    siteSourcePosition: siteSource?.position ?? null,
  };
}

/** Полный результат проверки: статус + разбор (для ok) либо честный отказ. */
export function parseNeuroAnswer(
  engine: NeuroEngine,
  snapshot: NeuroSnapshot,
  input: Pick<NeuroCheckInput, "brand" | "domain" | "competitors"> & { promptText: string },
): NeuroCheckResult {
  const parsed = parseAnswer(engine, snapshot, input);
  return {
    engine,
    promptText: input.promptText,
    status: parsed.status,
    reason: parsed.reason,
    answerText: parsed.answerText,
    sources: parsed.sources,
    mentions: parsed.mentions,
    fanoutQueries: parsed.fanoutQueries,
    siteCited: parsed.siteCited,
    siteSourcePosition: parsed.siteSourcePosition,
    snapshot: parsed.status === "ok" ? snapshot : null,
  };
}
