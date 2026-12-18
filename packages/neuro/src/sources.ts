import { normalizeDomainKey } from "./aggregate";

/**
 * Спека neuro-sources-screen: агрегаты цитируемых доменов/URL из ответов
 * ИИ-движков. Read-only поверх `ai_checks` — новых сборов не требует.
 *
 * Три среза:
 * - `domains` — топ цитируемых доменов (count, engines, prompts, lastSeen);
 * - `ourCitations` — проверки, где процитирован наш домен (url, engine,
 *   prompt, позиция);
 * - `gapDomains` — домены, которые ИИ цитирует в ответах БЕЗ нашей цитаты:
 *   прямые кандидаты для outreach/контента.
 */

export interface NeuroSourceCheckSource {
  url: string;
  domain: string;
  title?: string;
  position: number;
}

/** Минимум полей ai_checks для агрегации (совместимо с AiCheckRow). */
export interface NeuroSourceCheck {
  engine: string;
  promptText: string;
  checkedAt: Date;
  siteCited: boolean;
  siteSourcePosition: number | null;
  sources: readonly NeuroSourceCheckSource[];
}

/**
 * Тип площадки-источника (эвристика по домену, не LLM): помогает отличить
 * UGC/форум от СМИ и каталогов при планировании аутрича.
 */
export type NeuroSourceType =
  | "media"
  | "ugc"
  | "forum"
  | "rating"
  | "catalog"
  | "marketplace"
  | "company"
  | "other";

const SOURCE_TYPE_RULES: ReadonlyArray<{ type: NeuroSourceType; pattern: RegExp }> = [
  { type: "marketplace", pattern: /(avito|ozon|wildberries|market\.yandex|aliexpress|kaspi|youla)/i },
  { type: "ugc", pattern: /(reddit|habr\.|vc\.ru|pikabu|otzovik|irecommend|youtube\.com|youtu\.be|vk\.com|t\.me|dzen\.ru|livejournal|medium\.com)/i },
  { type: "forum", pattern: /(forum|stackoverflow|stackexchange|qna\.|otvet\.mail|bolshoyvopros)/i },
  { type: "rating", pattern: /(rating|top-|top10|rejting|reyting|рейтинг)/i },
  { type: "catalog", pattern: /(catalog|2gis|zoon\.|yelp|tripadvisor|sprav|orgpage)/i },
  { type: "media", pattern: /(news|ria\.ru|rbc\.ru|kommersant\.ru|vedomosti\.ru|forbes\.ru|tass\.ru|lenta\.ru|gazeta\.ru|interfax)/i },
];

export const NEURO_SOURCE_TYPE_LABELS: Record<NeuroSourceType, string> = {
  media: "СМИ",
  ugc: "UGC",
  forum: "форум",
  rating: "рейтинг",
  catalog: "каталог",
  marketplace: "маркетплейс",
  company: "компания",
  other: "прочее",
};

export function classifySourceType(domain: string): NeuroSourceType {
  const value = domain.trim().toLowerCase();
  if (!value) return "other";
  for (const rule of SOURCE_TYPE_RULES) {
    if (rule.pattern.test(value)) return rule.type;
  }
  return "other";
}

export interface NeuroSourceDomainAgg {
  domain: string;
  /** Эвристический тип площадки. */
  type: NeuroSourceType;
  /** Всего вхождений домена в источниках (сумма по проверкам). */
  citations: number;
  /** Сколько разных проверок цитировали домен. */
  checks: number;
  engines: string[];
  /** Сколько разных промптов приводили к цитированию. */
  prompts: number;
  lastSeen: Date;
}

export interface NeuroOurCitation {
  url: string;
  domain: string;
  engine: string;
  promptText: string;
  /** Позиция источника у движка (1-based), если известна. */
  position: number | null;
  checkedAt: Date;
}

export interface NeuroGapDomain {
  domain: string;
  type: NeuroSourceType;
  /** Проверок без нашей цитаты, где домен был в источниках. */
  gapCitations: number;
  /** Всего цитирований домена в окне (контекст охвата). */
  totalCitations: number;
}

export interface NeuroSourcesAggregate {
  /** Всего ok-проверок в выборке (честная пометка «замеров: N»). */
  checksTotal: number;
  /** Проверок с нашей цитатой. */
  ourChecks: number;
  domains: NeuroSourceDomainAgg[];
  ourCitations: NeuroOurCitation[];
  gapDomains: NeuroGapDomain[];
}

function isOurDomain(domain: string, ourDomain: string): boolean {
  const key = normalizeDomainKey(domain);
  const ours = normalizeDomainKey(ourDomain);
  return key === ours || key.endsWith(`.${ours}`);
}

export function aggregateNeuroSources(
  checks: readonly NeuroSourceCheck[],
  ourDomain: string,
): NeuroSourcesAggregate {
  const domainMap = new Map<
    string,
    {
      citations: number;
      checkIds: Set<number>;
      engines: Set<string>;
      prompts: Set<string>;
      lastSeen: Date;
    }
  >();
  const ourCitations: NeuroOurCitation[] = [];
  // gap: domain → {gapChecks: Set<index>, total: number}
  const gapMap = new Map<string, { gapChecks: Set<number>; total: number }>();
  let ourChecks = 0;

  checks.forEach((check, index) => {
    for (const source of check.sources) {
      const key = normalizeDomainKey(source.domain || source.url);
      if (key.length === 0) continue;
      const agg = domainMap.get(key) ?? {
        citations: 0,
        checkIds: new Set<number>(),
        engines: new Set<string>(),
        prompts: new Set<string>(),
        lastSeen: check.checkedAt,
      };
      agg.citations += 1;
      agg.checkIds.add(index);
      agg.engines.add(check.engine);
      agg.prompts.add(check.promptText);
      if (check.checkedAt > agg.lastSeen) agg.lastSeen = check.checkedAt;
      domainMap.set(key, agg);

      const gap = gapMap.get(key) ?? { gapChecks: new Set<number>(), total: 0 };
      gap.total += 1;
      if (!check.siteCited) gap.gapChecks.add(index);
      gapMap.set(key, gap);

      if (isOurDomain(source.domain, ourDomain)) {
        ourCitations.push({
          url: source.url,
          domain: key,
          engine: check.engine,
          promptText: check.promptText,
          position: source.position ?? check.siteSourcePosition,
          checkedAt: check.checkedAt,
        });
      }
    }
    if (check.siteCited) ourChecks += 1;
  });

  const domains = [...domainMap.entries()]
    .map(([domain, agg]) => ({
      domain,
      type: classifySourceType(domain),
      citations: agg.citations,
      checks: agg.checkIds.size,
      engines: [...agg.engines].sort(),
      prompts: agg.prompts.size,
      lastSeen: agg.lastSeen,
    }))
    .sort((a, b) => b.citations - a.citations || a.domain.localeCompare(b.domain));

  const gapDomains = [...gapMap.entries()]
    .filter(([, gap]) => gap.gapChecks.size > 0)
    .map(([domain, gap]) => ({
      domain,
      type: classifySourceType(domain),
      gapCitations: gap.gapChecks.size,
      totalCitations: gap.total,
    }))
    .sort((a, b) => b.gapCitations - a.gapCitations || a.domain.localeCompare(b.domain));

  ourCitations.sort(
    (a, b) => b.checkedAt.getTime() - a.checkedAt.getTime(),
  );

  return {
    checksTotal: checks.length,
    ourChecks,
    domains,
    ourCitations,
    gapDomains,
  };
}
