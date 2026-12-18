/**
 * §17.16: PageRank по внутренним ссылкам краула.
 *
 * Чистые функции без сети/БД: вход — рёбра src→dst, выход — equity на URL и
 * список orphans. Это не «настоящий» Google PageRank, а его детерминированная
 * модель на нашем крауле: она нужна для сравнимости страниц между собой, а не
 * как абсолютная величина.
 */

export interface LinkEdge {
  src: string;
  dst: string;
}

export interface PageRankOptions {
  /** Коэффициент затухания (§17.16), по умолчанию 0.85. */
  damping?: number;
  /** Число итераций; фиксировано, чтобы результат был воспроизводим. */
  iterations?: number;
}

export const PAGERANK_DEFAULTS = { damping: 0.85, iterations: 20 } as const;

export interface PageRankResult {
  /** Нормализованный equity: сумма по всем страницам = 1. */
  equity: Map<string, number>;
  /** Страницы без входящих внутренних ссылок (кроме стартовой). */
  orphans: string[];
  /** URL с максимальным equity, по убыванию. */
  ranked: Array<{ url: string; equity: number }>;
}

/**
 * PageRank с нормализацией на 1. `startUrl` исключается из orphans: главная
 * страница по определению не обязана иметь входящие ссылки.
 */
export function computePageRank(
  pages: readonly string[],
  edges: readonly LinkEdge[],
  startUrl: string | null,
  options: PageRankOptions = {},
): PageRankResult {
  const damping = options.damping ?? PAGERANK_DEFAULTS.damping;
  const iterations = options.iterations ?? PAGERANK_DEFAULTS.iterations;

  const nodes = [...new Set(pages)];
  const index = new Map<string, number>();
  nodes.forEach((url, i) => index.set(url, i));

  // Внешние и битые ссылки не участвуют: считаем только рёбра внутри краула.
  const out = nodes.map<number[]>(() => []);
  const incoming = nodes.map<number[]>(() => []);
  for (const edge of edges) {
    const from = index.get(edge.src);
    const to = index.get(edge.dst);
    if (from === undefined || to === undefined) continue;
    if (from === to) continue; // self-link не передаёт equity
    out[from]!.push(to);
    incoming[to]!.push(from);
  }

  const n = nodes.length;
  if (n === 0) return { equity: new Map(), orphans: [], ranked: [] };

  let rank = new Array<number>(n).fill(1 / n);
  for (let step = 0; step < iterations; step += 1) {
    const next = new Array<number>(n).fill((1 - damping) / n);
    for (let from = 0; from < n; from += 1) {
      const targets = out[from]!;
      if (targets.length === 0) {
        // «Висячие» страницы распределяют вес равномерно: иначе equity теряется.
        const share = (damping * rank[from]!) / n;
        for (let to = 0; to < n; to += 1) next[to]! += share;
        continue;
      }
      const share = (damping * rank[from]!) / targets.length;
      for (const to of targets) next[to]! += share;
    }
    rank = next;
  }

  const total = rank.reduce((sum, value) => sum + value, 0) || 1;
  const equity = new Map<string, number>();
  nodes.forEach((url, i) => equity.set(url, rank[i]! / total));

  const startKey = startUrl ? nodes[index.get(startUrl) ?? -1] : undefined;
  const orphans = nodes.filter(
    (url, i) => incoming[i]!.length === 0 && url !== startKey,
  );

  const ranked = [...equity.entries()]
    .map(([url, value]) => ({ url, equity: value }))
    .sort((a, b) => b.equity - a.equity || a.url.localeCompare(b.url));

  return { equity, orphans, ranked };
}

export interface AnchorStat {
  anchor: string;
  count: number;
}

export interface AnchorReport {
  /** Анкоры, ведущие на URL, по частоте. */
  byTarget: Map<string, AnchorStat[]>;
  /**
   * URL с «слабыми» анкорами: пустой/общий анкор либо один и тот же анкор
   * на все ссылки. Это сигнал пересмотреть текст ссылки, а не приговор.
   */
  weakTargets: string[];
}

const WEAK_ANCHORS = new Set([
  "",
  "click here",
  "here",
  "ссылка",
  "здесь",
  "подробнее",
  "читать далее",
  "перейти",
  "далее",
  "тут",
]);

/** §17.16: распределение анкоров по целевым URL. */
export function analyzeAnchors(
  links: ReadonlyArray<{ dst: string; anchor: string | null }>,
): AnchorReport {
  const byTarget = new Map<string, Map<string, number>>();
  for (const link of links) {
    const anchor = (link.anchor ?? "").trim().toLowerCase();
    const counts = byTarget.get(link.dst) ?? new Map<string, number>();
    counts.set(anchor, (counts.get(anchor) ?? 0) + 1);
    byTarget.set(link.dst, counts);
  }

  const result = new Map<string, AnchorStat[]>();
  const weakTargets: string[] = [];
  for (const [dst, counts] of byTarget) {
    const stats = [...counts.entries()]
      .map(([anchor, count]) => ({ anchor, count }))
      .sort((a, b) => b.count - a.count || a.anchor.localeCompare(b.anchor));
    result.set(dst, stats);

    const total = stats.reduce((sum, stat) => sum + stat.count, 0);
    const weak = stats.filter((stat) => WEAK_ANCHORS.has(stat.anchor));
    const weakCount = weak.reduce((sum, stat) => sum + stat.count, 0);
    // Больше половины ссылок — «здесь/подробнее» или один анкор на всё.
    if (total > 0 && (weakCount / total > 0.5 || stats.length === 1 && weakCount > 0)) {
      weakTargets.push(dst);
    }
  }

  return { byTarget: result, weakTargets };
}
