import { computePageRank, analyzeAnchors, type LinkEdge, type PageRankResult } from "./pagerank";

/**
 * §17.15: каннибализация — конфликты URL по запросам.
 *
 * Три независимых признака, каждый проверяется отдельно:
 *   1. `multi_url` — в ТОП по запросу больше одного нашего URL (на последнем срезе);
 *   2. `ranking_switch` — `ranking_url` менялся минимум `minRankingSwitches` раз
 *      за окно (нестабильный лидер, а не «разовое» колебание);
 *   3. `multi_target` — на запрос назначено больше одного целевого URL.
 *
 * Ни один признак не «доказывает» проблему сам по себе: это повод разобраться,
 * поэтому конфликт — это сигнал с severity, а не приговор. Все функции чистые:
 * вход — срезы позиций и назначенные target, выход — конфликты и задачи.
 */

export type CannibalizationKind = "multi_url" | "ranking_switch" | "multi_target";

export interface PositionSnapshot {
  keywordId: string;
  phrase: string;
  /** YYYY-MM-DD. */
  date: string;
  engine: string;
  region: string;
  device: string;
  organicPosition: number | null;
  rankingUrl: string | null;
  ourUrls: readonly string[];
  status: string;
}

export interface KeywordTargetRef {
  keywordId: string;
  url: string;
  isPrimary: boolean;
}

export interface CannibalizationConflict {
  keywordId: string;
  phrase: string;
  kind: CannibalizationKind;
  severity: "critical" | "warning" | "info";
  /** Наши URL, участвующие в конфликте (для multi_target — назначенные target). */
  urls: string[];
  /** Даты срезов, на которых виден признак (для multi_url/ranking_switch). */
  dates: string[];
  /** Срез, к которому относится конфликт (multi_target — без среза). */
  engine: string | null;
  region: string | null;
  device: string | null;
  detail: string;
}

export interface CannibalizationInput {
  positions: readonly PositionSnapshot[];
  targets?: readonly KeywordTargetRef[];
  /** Окно в днях; срезы старше не учитываются. */
  windowDays: number;
  /** Глубина ТОП, по умолчанию 10. */
  topDepth?: number;
  /** Сколько смен ranking_url считать конфликтом, по умолчанию 3. */
  minRankingSwitches?: number;
  now?: Date;
}

export interface CannibalizationResult {
  conflicts: CannibalizationConflict[];
  /** Сколько уникальных фраз (по keywordId) попало в окно. */
  keywordsScanned: number;
  /** Сколько срезов участвовало в проверке. */
  snapshotsScanned: number;
  /** Фразы с конфликтами (уникальные keywordId). */
  keywordsWithConflicts: number;
  notes: string[];
}

export const CANNIBALIZATION_DEFAULTS = {
  topDepth: 10,
  minRankingSwitches: 3,
} as const;

/** Ключ среза: один и тот же запрос в разных регионах/движках — разные выдачи. */
function seriesKey(snapshot: PositionSnapshot): string {
  return [snapshot.keywordId, snapshot.engine, snapshot.region, snapshot.device].join("|");
}

function isoDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** Смены лидера: считаем только переходы между двумя известными URL. */
export function countRankingSwitches(urls: ReadonlyArray<string | null>): number {
  let switches = 0;
  let previous: string | null = null;
  for (const url of urls) {
    if (url === null) continue; // «не найдено» — это не смена лидера
    if (previous !== null && previous !== url) switches += 1;
    previous = url;
  }
  return switches;
}

export function detectCannibalization(input: CannibalizationInput): CannibalizationResult {
  const topDepth = input.topDepth ?? CANNIBALIZATION_DEFAULTS.topDepth;
  const minRankingSwitches =
    input.minRankingSwitches ?? CANNIBALIZATION_DEFAULTS.minRankingSwitches;
  const now = input.now ?? new Date();
  const cutoff = isoDay(new Date(now.getTime() - input.windowDays * 24 * 60 * 60 * 1000));

  const inWindow = input.positions.filter((snapshot) => snapshot.date >= cutoff);
  const notes: string[] = [];
  const dropped = input.positions.length - inWindow.length;
  if (dropped > 0) {
    notes.push(`срезы старше окна ${input.windowDays} дн. не учитывались: ${dropped}`);
  }

  const series = new Map<string, PositionSnapshot[]>();
  for (const snapshot of inWindow) {
    const key = seriesKey(snapshot);
    const list = series.get(key) ?? [];
    list.push(snapshot);
    series.set(key, list);
  }

  const conflicts: CannibalizationConflict[] = [];
  const keywords = new Set<string>();

  for (const snapshots of series.values()) {
    snapshots.sort((a, b) => a.date.localeCompare(b.date));
    const first = snapshots[0]!;
    keywords.add(first.keywordId);

    // 1. Больше одного нашего URL в ТОП на последнем срезе.
    const latest = snapshots[snapshots.length - 1]!;
    const ourUrls = [...new Set(latest.ourUrls)];
    if (
      ourUrls.length > 1 &&
      latest.organicPosition !== null &&
      latest.organicPosition <= topDepth
    ) {
      conflicts.push({
        keywordId: latest.keywordId,
        phrase: latest.phrase,
        kind: "multi_url",
        severity: "warning",
        urls: ourUrls,
        dates: [latest.date],
        engine: latest.engine,
        region: latest.region,
        device: latest.device,
        detail: `в ТОП-${topDepth} ${ourUrls.length} наших URL, лучшая позиция ${latest.organicPosition}`,
      });
    }

    // 2. Частая смена ranking_url за окно.
    const switches = countRankingSwitches(snapshots.map((snapshot) => snapshot.rankingUrl));
    if (switches >= minRankingSwitches) {
      const leaders = [
        ...new Set(
          snapshots
            .map((snapshot) => snapshot.rankingUrl)
            .filter((url): url is string => url !== null),
        ),
      ];
      conflicts.push({
        keywordId: first.keywordId,
        phrase: first.phrase,
        kind: "ranking_switch",
        severity: "info",
        urls: leaders,
        dates: snapshots.map((snapshot) => snapshot.date),
        engine: first.engine,
        region: first.region,
        device: first.device,
        detail: `ranking_url менялся ${switches} раз за ${input.windowDays} дн. (лидеров: ${leaders.length})`,
      });
    }
  }

  // 3. Больше одного назначенного target на запрос.
  const targetsByKeyword = new Map<string, KeywordTargetRef[]>();
  for (const target of input.targets ?? []) {
    const list = targetsByKeyword.get(target.keywordId) ?? [];
    list.push(target);
    targetsByKeyword.set(target.keywordId, list);
  }
  const phrases = new Map<string, string>();
  for (const snapshot of inWindow) phrases.set(snapshot.keywordId, snapshot.phrase);

  for (const [keywordId, targets] of targetsByKeyword) {
    const urls = [...new Set(targets.map((target) => target.url))];
    if (urls.length <= 1) continue;
    keywords.add(keywordId);
    const primary = targets.find((target) => target.isPrimary)?.url ?? null;
    conflicts.push({
      keywordId,
      phrase: phrases.get(keywordId) ?? "",
      kind: "multi_target",
      severity: "critical",
      urls,
      dates: [],
      engine: null,
      region: null,
      device: null,
      detail:
        primary === null
          ? `на запрос назначено ${urls.length} target без primary`
          : `на запрос назначено ${urls.length} target, primary — ${primary}`,
    });
  }

  conflicts.sort(
    (a, b) =>
      a.keywordId.localeCompare(b.keywordId) ||
      a.kind.localeCompare(b.kind) ||
      a.urls.join(",").localeCompare(b.urls.join(",")),
  );

  return {
    conflicts,
    keywordsScanned: keywords.size,
    snapshotsScanned: inWindow.length,
    keywordsWithConflicts: new Set(conflicts.map((conflict) => conflict.keywordId)).size,
    notes,
  };
}

// ---------------------------------------------------------------------------
// Keymap «страница ↔ ключи»: реестр, какие запросы ведут на какой URL.
// ---------------------------------------------------------------------------

export interface KeymapKeyword {
  keywordId: string;
  phrase: string;
  /** Лучшая позиция последнего среза в окне (null — URL только назначен target). */
  position: number | null;
  /** URL входит в ourUrls последнего среза в пределах topDepth. */
  inSerpTop: boolean;
  /** URL назначен target на запрос. */
  isTarget: boolean;
  /** URL — primary target на запрос. */
  isPrimaryTarget: boolean;
}

export interface KeymapEntry {
  url: string;
  keywords: KeymapKeyword[];
}

export interface KeywordKeymap {
  /** Отсортировано по url, внутри — по phrase. */
  entries: KeymapEntry[];
  /** Уникальные keywordId, попавшие хотя бы в одну запись. */
  keywordsMapped: number;
  pagesMapped: number;
}

export interface KeymapInput {
  positions: readonly PositionSnapshot[];
  targets?: readonly KeywordTargetRef[];
  windowDays: number;
  topDepth?: number;
  now?: Date;
}

/**
 * Собирает реестр «страница ↔ ключи» из уже собранных данных: последний срез
 * каждой серии (keyword+engine+region+device) в окне и назначенные target.
 * SERP-факт (ourUrls в ТОП) и намерение (keyword_targets) — разные источники,
 * поэтому у записи видны оба.
 */
export function buildKeywordKeymap(input: KeymapInput): KeywordKeymap {
  const topDepth = input.topDepth ?? CANNIBALIZATION_DEFAULTS.topDepth;
  const now = input.now ?? new Date();
  const cutoff = isoDay(new Date(now.getTime() - input.windowDays * 24 * 60 * 60 * 1000));

  const byUrl = new Map<string, Map<string, KeymapKeyword>>();
  const put = (url: string, keyword: KeymapKeyword): void => {
    let keywords = byUrl.get(url);
    if (!keywords) {
      keywords = new Map();
      byUrl.set(url, keywords);
    }
    const existing = keywords.get(keyword.keywordId);
    if (existing) {
      existing.inSerpTop = existing.inSerpTop || keyword.inSerpTop;
      existing.isTarget = existing.isTarget || keyword.isTarget;
      existing.isPrimaryTarget = existing.isPrimaryTarget || keyword.isPrimaryTarget;
      if (keyword.position !== null && (existing.position === null || keyword.position < existing.position)) {
        existing.position = keyword.position;
      }
      if (!existing.phrase && keyword.phrase) existing.phrase = keyword.phrase;
      return;
    }
    keywords.set(keyword.keywordId, { ...keyword });
  };

  const inWindow = input.positions.filter((snapshot) => snapshot.date >= cutoff);
  const series = new Map<string, PositionSnapshot>();
  for (const snapshot of inWindow) {
    const key = seriesKey(snapshot);
    const current = series.get(key);
    if (!current || snapshot.date > current.date) series.set(key, snapshot);
  }
  for (const snapshot of series.values()) {
    if (snapshot.ourUrls.length === 0) continue;
    if (snapshot.organicPosition === null || snapshot.organicPosition > topDepth) continue;
    for (const url of new Set(snapshot.ourUrls)) {
      put(url, {
        keywordId: snapshot.keywordId,
        phrase: snapshot.phrase,
        position: snapshot.organicPosition,
        inSerpTop: true,
        isTarget: false,
        isPrimaryTarget: false,
      });
    }
  }

  for (const target of input.targets ?? []) {
    put(target.url, {
      keywordId: target.keywordId,
      phrase: "",
      position: null,
      inSerpTop: false,
      isTarget: true,
      isPrimaryTarget: target.isPrimary,
    });
  }

  // Фразы для target-only записей: из любого среза того же keywordId в окне.
  const phraseByKeyword = new Map<string, string>();
  for (const snapshot of inWindow) {
    if (!phraseByKeyword.has(snapshot.keywordId)) phraseByKeyword.set(snapshot.keywordId, snapshot.phrase);
  }

  const entries: KeymapEntry[] = [...byUrl.entries()]
    .map(([url, keywords]) => ({
      url,
      keywords: [...keywords.values()]
        .map((keyword) =>
          keyword.phrase
            ? keyword
            : { ...keyword, phrase: phraseByKeyword.get(keyword.keywordId) ?? "" },
        )
        .sort((a, b) => a.phrase.localeCompare(b.phrase, "ru") || a.keywordId.localeCompare(b.keywordId)),
    }))
    .filter((entry) => entry.keywords.length > 0)
    .sort((a, b) => a.url.localeCompare(b.url));

  return {
    entries,
    keywordsMapped: new Set(entries.flatMap((entry) => entry.keywords.map((k) => k.keywordId))).size,
    pagesMapped: entries.length,
  };
}

// ---------------------------------------------------------------------------
// §17.16: перелинковка — PageRank, orphans и анкоры.
// ---------------------------------------------------------------------------

export interface LinkGraphPage {
  url: string;
  title?: string | null;
}

export interface LinkGraphLink {
  src: string;
  dst: string;
  anchor: string | null;
  internal?: boolean;
}

export interface LinkRecommendation {
  from: string;
  to: string;
  anchor: string;
  reason: "orphan" | "conflict_target";
  fromEquity: number;
  toEquity: number;
}

export interface LinkGraphReport {
  pageCount: number;
  linkCount: number;
  internalLinkCount: number;
  orphans: string[];
  /** Топ страниц по equity (нормировано, сумма = 1). */
  top: Array<{ url: string; equity: number }>;
  weakAnchorTargets: string[];
  recommendations: LinkRecommendation[];
}

export interface LinkGraphInput {
  pages: readonly LinkGraphPage[];
  links: readonly LinkGraphLink[];
  startUrl: string | null;
  /** URL, которым нужны входящие ссылки (например, выбранные target). */
  targets?: readonly string[];
  maxRecommendations?: number;
  donorsPerTarget?: number;
}

export const LINKING_DEFAULTS = { maxRecommendations: 20, donorsPerTarget: 2 } as const;

/**
 * Анкор из реального заголовка страницы. Если заголовка нет — последний
 * осмысленный сегмент пути; выдумывать фразу нельзя, поэтому пустой URL-корень
 * остаётся хостом.
 */
export function anchorFor(page: LinkGraphPage | undefined, url: string): string {
  const title = page?.title?.trim();
  if (title) return title;
  try {
    const parsed = new URL(url);
    const segments = parsed.pathname.split("/").filter(Boolean);
    const last = segments[segments.length - 1];
    if (last) return decodeURIComponent(last).replace(/[-_]+/g, " ").replace(/\.\w+$/, "");
    return parsed.hostname;
  } catch {
    return url;
  }
}

export function analyzeLinkGraph(input: LinkGraphInput): LinkGraphReport {
  const maxRecommendations = input.maxRecommendations ?? LINKING_DEFAULTS.maxRecommendations;
  const donorsPerTarget = input.donorsPerTarget ?? LINKING_DEFAULTS.donorsPerTarget;

  const pageUrls = [...new Set(input.pages.map((page) => page.url))];
  const pageByUrl = new Map(input.pages.map((page) => [page.url, page]));
  const internal = input.links.filter((link) => link.internal !== false);

  const edges: LinkEdge[] = internal.map((link) => ({ src: link.src, dst: link.dst }));
  const pagerank: PageRankResult = computePageRank(pageUrls, edges, input.startUrl);
  const anchors = analyzeAnchors(internal.map((link) => ({ dst: link.dst, anchor: link.anchor })));

  const existing = new Set(internal.map((link) => `${link.src}\u0000${link.dst}`));
  const targetSet = new Set((input.targets ?? []).filter((url) => pageByUrl.has(url)));
  for (const orphan of pagerank.orphans) targetSet.add(orphan);

  const recommendations: LinkRecommendation[] = [];
  const usedEdges = new Set<string>();

  // Сначала страницы с самым низким equity: им ссылки нужнее.
  const needed = [...targetSet].sort(
    (a, b) => (pagerank.equity.get(a) ?? 0) - (pagerank.equity.get(b) ?? 0) || a.localeCompare(b),
  );

  for (const target of needed) {
    if (recommendations.length >= maxRecommendations) break;
    const targetEquity = pagerank.equity.get(target) ?? 0;
    const reason: LinkRecommendation["reason"] = pagerank.orphans.includes(target)
      ? "orphan"
      : "conflict_target";
    const anchor = anchorFor(pageByUrl.get(target), target);

    const donors = pageUrls
      .filter((url) => url !== target)
      .filter((url) => (pagerank.equity.get(url) ?? 0) > targetEquity)
      .filter((url) => !existing.has(`${url}\u0000${target}`))
      .sort(
        (a, b) =>
          (pagerank.equity.get(b) ?? 0) - (pagerank.equity.get(a) ?? 0) || a.localeCompare(b),
      )
      .slice(0, donorsPerTarget);

    for (const donor of donors) {
      if (recommendations.length >= maxRecommendations) break;
      const edgeKey = `${donor}\u0000${target}`;
      if (usedEdges.has(edgeKey)) continue;
      usedEdges.add(edgeKey);
      recommendations.push({
        from: donor,
        to: target,
        anchor,
        reason,
        fromEquity: pagerank.equity.get(donor) ?? 0,
        toEquity: targetEquity,
      });
    }
  }

  return {
    pageCount: pageUrls.length,
    linkCount: input.links.length,
    internalLinkCount: internal.length,
    orphans: pagerank.orphans,
    top: pagerank.ranked.slice(0, 10),
    weakAnchorTargets: anchors.weakTargets,
    recommendations,
  };
}
