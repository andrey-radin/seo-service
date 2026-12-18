import { normalizeHostname, registrableDomain } from "@seo/shared";
import type { AiCheckRow } from "@seo/db";

/**
 * Source-gap (GEO/AEO): домены, на которые ссылаются ИИ-ответы в промптах,
 * где наш бренд/сайт не упомянут. Это карта для аутрича: где мы «пропущены»
 * чаще всего, с примерами URL и промптов.
 *
 * Только детерминированные подсчёты по накопленной базе `ai_checks`
 * (status=ok); пустая база даёт честный ноль с заметкой, а не выдуманные данные.
 */

export const SOURCE_GAP_LIMITS = {
  maxChecks: 5_000,
  defaultPeriodDays: 30,
  defaultMinAppearances: 2,
  defaultLimit: 20,
  exampleUrls: 3,
  examplePrompts: 3,
} as const;

export interface SourceGapOptions {
  /** Окно выборки в днях (только для отчёта; фильтр делает репозиторий). */
  periodDays?: number;
  projectDomain: string | null;
  /** Домены наборов промптов (могут отличаться от домена проекта). */
  ourDomains?: readonly string[];
  /** Подтверждённые/отслеживаемые конкуренты. */
  competitorDomains?: readonly string[];
  minAppearances?: number;
  limit?: number;
  now?: () => Date;
}

export interface SourceGapDomain {
  domain: string;
  /** Проверки без упоминания нас, где домен процитирован. */
  missedChecks: number;
  /** Все проверки с этим доменом в источниках. */
  appearances: number;
  /** Различные промпты в missed-проверках. */
  prompts: number;
  engines: string[];
  /** Из missed: сколько раз рядом упомянут конкурент. */
  withCompetitor: number;
  exampleUrls: string[];
  examplePrompts: string[];
}

export interface SourceGapReport {
  checkedAt: string;
  projectId: string;
  periodDays: number;
  engines: string[];
  checks: {
    total: number;
    /** Проверки без упоминания/цитирования нас. */
    withoutUs: number;
  };
  sourcesSeen: number;
  gapDomains: SourceGapDomain[];
  notes: string[];
}

function mentionCount(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return Math.max(0, value);
  if (typeof value === "boolean") return value ? 1 : 0;
  if (Array.isArray(value)) return value.length;
  if (value && typeof value === "object") {
    const count = (value as { count?: unknown }).count;
    if (typeof count === "number" && Number.isFinite(count)) return Math.max(0, count);
    return 1;
  }
  return 0;
}

export function totalMentions(map: Record<string, unknown>): number {
  let total = 0;
  for (const value of Object.values(map)) total += mentionCount(value);
  return total;
}

/** Регистрируемый домен из URL или «голого» хоста; null — некорректный вход. */
export function siteKeyOf(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const url = trimmed.includes("://") ? new URL(trimmed) : new URL(`https://${trimmed}`);
    const host = normalizeHostname(url.hostname);
    if (!host || !host.includes(".")) return null;
    return registrableDomain(host) ?? host;
  } catch {
    return null;
  }
}

export function buildSourceGap(
  projectId: string,
  checks: readonly AiCheckRow[],
  options: SourceGapOptions,
): SourceGapReport {
  const minAppearances = options.minAppearances ?? SOURCE_GAP_LIMITS.defaultMinAppearances;
  const limit = options.limit ?? SOURCE_GAP_LIMITS.defaultLimit;
  const now = options.now?.() ?? new Date();

  const ourKeys = new Set<string>();
  for (const raw of [options.projectDomain, ...(options.ourDomains ?? [])]) {
    if (!raw) continue;
    const key = siteKeyOf(raw);
    if (key) ourKeys.add(key);
  }
  const competitorKeys = new Set<string>();
  for (const raw of options.competitorDomains ?? []) {
    const key = siteKeyOf(raw);
    if (key) competitorKeys.add(key);
  }

  interface Accumulator {
    domain: string;
    missedChecks: number;
    appearances: number;
    prompts: Set<string>;
    engines: Set<string>;
    withCompetitor: number;
    urls: Set<string>;
    promptTexts: Set<string>;
  }
  const byDomain = new Map<string, Accumulator>();
  let withoutUs = 0;

  for (const check of checks) {
    const wePresent = check.siteCited || totalMentions(check.brandMentions) > 0;
    if (!wePresent) withoutUs += 1;
    const competitorPresent = totalMentions(check.competitorMentions) > 0;

    const seenInCheck = new Set<string>();
    for (const source of check.sources ?? []) {
      const key = siteKeyOf(source.domain || source.url);
      if (!key || ourKeys.has(key) || seenInCheck.has(key)) continue;
      seenInCheck.add(key);
      const entry = byDomain.get(key) ?? {
        domain: key,
        missedChecks: 0,
        appearances: 0,
        prompts: new Set<string>(),
        engines: new Set<string>(),
        withCompetitor: 0,
        urls: new Set<string>(),
        promptTexts: new Set<string>(),
      };
      entry.appearances += 1;
      if (!wePresent) {
        entry.missedChecks += 1;
        entry.prompts.add(check.promptId);
        entry.engines.add(check.engine);
        if (competitorPresent || competitorKeys.has(key)) entry.withCompetitor += 1;
        if (source.url) entry.urls.add(source.url);
        if (check.promptText) entry.promptTexts.add(check.promptText);
      }
      byDomain.set(key, entry);
    }
  }

  const gapDomains: SourceGapDomain[] = [...byDomain.values()]
    .filter((entry) => entry.missedChecks >= minAppearances)
    .sort(
      (left, right) =>
        right.missedChecks - left.missedChecks
        || right.appearances - left.appearances
        || left.domain.localeCompare(right.domain),
    )
    .slice(0, limit)
    .map((entry) => ({
      domain: entry.domain,
      missedChecks: entry.missedChecks,
      appearances: entry.appearances,
      prompts: entry.prompts.size,
      engines: [...entry.engines].sort(),
      withCompetitor: entry.withCompetitor,
      exampleUrls: [...entry.urls].slice(0, SOURCE_GAP_LIMITS.exampleUrls),
      examplePrompts: [...entry.promptTexts].slice(0, SOURCE_GAP_LIMITS.examplePrompts),
    }));

  const engines = [...new Set(checks.map((check) => check.engine))].sort();
  const notes: string[] = [
    "учитываются только успешные проверки (status=ok) за период",
    "собственные домены проекта и наборов промптов исключены из списка",
  ];
  if (checks.length === 0) {
    notes.push("успешных нейро-проверок за период нет — запустите нейро-мониторинг");
  } else if (gapDomains.length === 0) {
    notes.push("пробелов не найдено: часто цитируемые источники не встречаются в ответах без нас");
  }
  if (competitorKeys.size === 0) {
    notes.push("конкуренты не заданы в наборе промптов — withCompetitor учитывает только упоминания в ответах");
  }

  return {
    checkedAt: now.toISOString(),
    projectId,
    periodDays: options.periodDays ?? SOURCE_GAP_LIMITS.defaultPeriodDays,
    engines,
    checks: { total: checks.length, withoutUs },
    sourcesSeen: byDomain.size,
    gapDomains,
    notes,
  };
}

function csvField(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

/** CSV для аутрича: один домен на строку, примеры URL через пробел. */
export function buildSourceGapCsv(report: SourceGapReport): string {
  const header = [
    "domain",
    "missed_checks",
    "appearances",
    "prompts",
    "engines",
    "with_competitor",
    "example_urls",
  ];
  const rows = report.gapDomains.map((row) => [
    row.domain,
    String(row.missedChecks),
    String(row.appearances),
    String(row.prompts),
    row.engines.join("|"),
    String(row.withCompetitor),
    row.exampleUrls.join(" "),
  ]);
  return [header, ...rows].map((row) => row.map(csvField).join(",")).join("\n") + "\n";
}
