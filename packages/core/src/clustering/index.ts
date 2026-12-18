import { lemmatizePhrase } from "@seo/shared";

/**
 * Кластеризация семантики (§17.1, §17.22).
 *
 * byTop:
 *   soft — union, если |TOP_a ∩ TOP_b| ≥ threshold (по умолчанию 3);
 *   hard — soft + общий главный URL (TOP-1).
 *   Лидер кластера — максимальная частотность (Wordstat), tie-break по id/фразе.
 *   Фразы без ТОП (кэш пуст/частичный ТОП) → unclustered bucket, status=partial.
 *
 * byLemma / byMask — группировка по маске лемм (порядок не важен).
 */

export const CLUSTERING_VERSION = "1.0.0";

export type ClusterMethod = "soft" | "hard" | "lemma" | "mask";

export interface TopClusterInput {
  keywordId: string;
  phrase: string;
  /** URL выдачи сверху вниз, уже нормализованные. */
  top: readonly string[];
  /** Частотность для выбора лидера; отсутствие частоты не ломает кластеризацию. */
  frequency?: number | null;
}

export interface TopCluster {
  method: "soft" | "hard";
  leaderKeywordId: string;
  leaderPhrase: string;
  mainUrl: string | null;
  keywordIds: string[];
  phrases: string[];
}

export interface ClusteringResult<T> {
  method: ClusterMethod;
  status: "complete" | "partial";
  clusters: T[];
  /** Фразы, которые не удалось кластеризовать (нет ТОП/лемм). */
  unclustered: string[];
  version: string;
}

class UnionFind {
  private readonly parent: number[];
  private readonly rank: number[];

  constructor(size: number) {
    this.parent = Array.from({ length: size }, (_, index) => index);
    this.rank = new Array<number>(size).fill(0);
  }

  find(index: number): number {
    const parent = this.parent[index]!;
    if (parent !== index) {
      this.parent[index] = this.find(parent);
    }
    return this.parent[index]!;
  }

  union(left: number, right: number): void {
    const rootLeft = this.find(left);
    const rootRight = this.find(right);
    if (rootLeft === rootRight) return;
    const rankLeft = this.rank[rootLeft]!;
    const rankRight = this.rank[rootRight]!;
    if (rankLeft < rankRight) {
      this.parent[rootLeft] = rootRight;
    } else if (rankLeft > rankRight) {
      this.parent[rootRight] = rootLeft;
    } else {
      this.parent[rootRight] = rootLeft;
      this.rank[rootLeft] = rankLeft + 1;
    }
  }
}

export function intersectionSize(left: ReadonlySet<string>, right: ReadonlySet<string>): number {
  const [small, large] = left.size <= right.size ? [left, right] : [right, left];
  let count = 0;
  for (const value of small) {
    if (large.has(value)) count += 1;
  }
  return count;
}

export interface ClusterByTopOptions {
  method?: "soft" | "hard";
  /** Минимальное пересечение TOP-множеств (по умолчанию 3). */
  threshold?: number;
  /** Глубина учитываемой выдачи (TOP-10 по умолчанию). */
  depth?: number;
}

export function clusterByTop(
  input: readonly TopClusterInput[],
  options: ClusterByTopOptions = {},
): ClusteringResult<TopCluster> {
  const method = options.method ?? "soft";
  const threshold = options.threshold ?? 3;
  const depth = options.depth ?? 10;
  if (!Number.isInteger(threshold) || threshold < 1) {
    throw new Error(`Invalid cluster threshold: ${threshold}`);
  }

  const indexed = input.map((entry, index) => ({
    index,
    entry,
    top: entry.top.slice(0, depth),
    set: new Set(entry.top.slice(0, depth)),
  }));

  const withTop = indexed.filter((item) => item.top.length > 0);
  const unclustered = indexed.filter((item) => item.top.length === 0).map((item) => item.entry.phrase);

  const uf = new UnionFind(indexed.length);

  for (let i = 0; i < withTop.length; i += 1) {
    for (let j = i + 1; j < withTop.length; j += 1) {
      const left = withTop[i]!;
      const right = withTop[j]!;
      if (intersectionSize(left.set, right.set) < threshold) continue;
      if (method === "hard" && left.top[0] !== right.top[0]) continue;
      uf.union(left.index, right.index);
    }
  }

  const groups = new Map<number, typeof indexed>();
  for (const item of indexed) {
    const root = uf.find(item.index);
    const bucket = groups.get(root);
    if (bucket) bucket.push(item);
    else groups.set(root, [item]);
  }

  const clusters: TopCluster[] = [];
  for (const bucket of groups.values()) {
    // Одиночные фразы без пересечений остаются кластером из одной фразы:
    // это валидный результат, а не «unclustered» (ТОП есть).
    const sorted = [...bucket].sort((a, b) => {
      const freqA = a.entry.frequency ?? -1;
      const freqB = b.entry.frequency ?? -1;
      if (freqA !== freqB) return freqB - freqA;
      return a.entry.phrase.localeCompare(b.entry.phrase, "ru");
    });
    const leader = sorted[0]!;
    clusters.push({
      method,
      leaderKeywordId: leader.entry.keywordId,
      leaderPhrase: leader.entry.phrase,
      mainUrl: leader.top[0] ?? null,
      keywordIds: sorted.map((item) => item.entry.keywordId),
      phrases: sorted.map((item) => item.entry.phrase),
    });
  }

  clusters.sort(
    (a, b) => b.keywordIds.length - a.keywordIds.length || a.leaderPhrase.localeCompare(b.leaderPhrase, "ru"),
  );

  return {
    method,
    status: unclustered.length > 0 ? "partial" : "complete",
    clusters,
    unclustered,
    version: CLUSTERING_VERSION,
  };
}

// ---------------------------------------------------------------------------
// Лемма-группировка (§16.1: «лемма-группировка» в сценарии Семантика)
// ---------------------------------------------------------------------------

export interface LemmaClusterInput {
  keywordId: string;
  phrase: string;
  frequency?: number | null;
}

export interface LemmaCluster {
  method: "lemma" | "mask";
  mask: string;
  leaderKeywordId: string;
  leaderPhrase: string;
  keywordIds: string[];
  phrases: string[];
}

export interface ClusterByLemmaOptions {
  /** 'lemma' — пересечение масок лемм; 'mask' — строгое равенство маски. */
  method?: "lemma" | "mask";
  dropStopwords?: boolean;
}

/**
 * lemma: фразы объединяются, если маска одной является подмножеством другой
 * (union-find по пересечению масок); mask: строгое равенство маски.
 */
export function clusterByLemma(
  input: readonly LemmaClusterInput[],
  options: ClusterByLemmaOptions = {},
): ClusteringResult<LemmaCluster> {
  const method = options.method ?? "lemma";
  const dropStopwords = options.dropStopwords ?? true;

  const items = input.map((entry, index) => {
    const { mask } = lemmatizePhrase(entry.phrase, { dropStopwords });
    return {
      index,
      entry,
      mask,
      set: new Set(mask ? mask.split(" ") : []),
    };
  });

  const unclustered = items.filter((item) => item.set.size === 0).map((item) => item.entry.phrase);
  const usable = items.filter((item) => item.set.size > 0);
  const uf = new UnionFind(items.length);

  for (let i = 0; i < usable.length; i += 1) {
    for (let j = i + 1; j < usable.length; j += 1) {
      const left = usable[i]!;
      const right = usable[j]!;
      if (left.set.size === 0 || right.set.size === 0) continue;
      if (method === "mask") {
        if (left.mask === right.mask) uf.union(left.index, right.index);
        continue;
      }
      const inter = intersectionSize(left.set, right.set);
      const minSize = Math.min(left.set.size, right.set.size);
      // Подмножество масок — один интент («купить котёл» / «котёл купить»).
      if (inter === minSize) uf.union(left.index, right.index);
    }
  }

  const groups = new Map<number, typeof items>();
  for (const item of items) {
    if (item.set.size === 0) continue;
    const root = uf.find(item.index);
    const bucket = groups.get(root);
    if (bucket) bucket.push(item);
    else groups.set(root, [item]);
  }

  const clusters: LemmaCluster[] = [];
  for (const bucket of groups.values()) {
    const sorted = [...bucket].sort((a, b) => {
      const freqA = a.entry.frequency ?? -1;
      const freqB = b.entry.frequency ?? -1;
      if (freqA !== freqB) return freqB - freqA;
      return a.entry.phrase.localeCompare(b.entry.phrase, "ru");
    });
    const leader = sorted[0]!;
    clusters.push({
      method,
      mask: leader.mask,
      leaderKeywordId: leader.entry.keywordId,
      leaderPhrase: leader.entry.phrase,
      keywordIds: sorted.map((item) => item.entry.keywordId),
      phrases: sorted.map((item) => item.entry.phrase),
    });
  }

  clusters.sort((a, b) => b.keywordIds.length - a.keywordIds.length || a.mask.localeCompare(b.mask, "ru"));

  return {
    method,
    status: unclustered.length > 0 ? "partial" : "complete",
    clusters,
    unclustered,
    version: CLUSTERING_VERSION,
  };
}
