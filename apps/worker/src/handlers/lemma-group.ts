import { clusterByLemma, type LemmaCluster } from "@seo/core";
import { JobError, lemmatizePhrase, normalizeWord } from "@seo/shared";
import type { DomainStore } from "./store";
import type { JobContext, JobHandler, HandlerResult } from "./types";

/**
 * F-T1-06 «Лемматизация и группировка без SERP»: нормализация, дедуп и
 * кластеризация фраз по маскам лемм (`lemma` — вложенность масок, `mask` —
 * строгое равенство). Никакой выдачи не нужно — это локальный расчёт.
 *
 * `saveAsSet` пишет результат в `keyword_sets`/`keywords` для проекта
 * (без `projectId` набор не создаётся, и это сказано прямо).
 */

export interface LemmaGroupStats {
  totalPhrases: number;
  uniquePhrases: number;
  duplicates: number;
  /** Отброшено минус-словами. */
  excluded: number;
  clustered: number;
  unclustered: number;
  clusterCount: number;
  largestCluster: number;
}

export interface LemmaGroupReport {
  checkedAt: string;
  method: "lemma" | "mask";
  dropStopwords: boolean;
  stats: LemmaGroupStats;
  clusters: LemmaCluster[];
  unclustered: string[];
  excludedByMinus: string[];
  save: {
    requested: boolean;
    saved: boolean;
    setId: string | null;
    inserted: number;
    reason: string | null;
  };
  notes: string[];
}

export interface LemmaGroupInput {
  phrases: readonly string[];
  method: "lemma" | "mask";
  minusWords: readonly string[];
  dropStopwords?: boolean;
  maxPhrases?: number;
}

const DEFAULT_MAX_PHRASES = 50_000;

function minusLemmas(minusWords: readonly string[]): string[][] {
  return minusWords
    .map((word) => lemmatizePhrase(word, { dropStopwords: true }).lemmas)
    .filter((lemmas) => lemmas.length > 0);
}

function containsMinus(phraseLemmas: readonly string[], minus: readonly string[]): boolean {
  const set = new Set(phraseLemmas);
  return minus.every((lemma) => set.has(lemma));
}

export interface PreparedPhrases {
  unique: Array<{ phrase: string; mask: string }>;
  duplicates: number;
  excluded: string[];
}

/** Дедуп по нормализованному написанию и отсечение минус-слов до кластеризации. */
export function preparePhrases(
  phrases: readonly string[],
  minusWords: readonly string[],
  options: { dropStopwords?: boolean; maxPhrases?: number } = {},
): PreparedPhrases {
  const limit = options.maxPhrases ?? DEFAULT_MAX_PHRASES;
  const minus = minusLemmas(minusWords);
  const seen = new Set<string>();
  const unique: Array<{ phrase: string; mask: string }> = [];
  const excluded: string[] = [];
  let duplicates = 0;

  for (const raw of phrases) {
    const phrase = raw.replace(/\s+/g, " ").trim();
    if (!phrase) continue;
    const key = normalizeWord(phrase);
    if (!key) continue;
    if (seen.has(key)) {
      duplicates += 1;
      continue;
    }
    seen.add(key);

    const parsed = lemmatizePhrase(phrase, { dropStopwords: options.dropStopwords ?? true });
    if (minus.length > 0 && minus.some((entry) => containsMinus(parsed.lemmas, entry))) {
      excluded.push(phrase);
      continue;
    }
    if (unique.length >= limit) break;
    unique.push({ phrase, mask: parsed.mask });
  }

  return { unique, duplicates, excluded };
}

export function buildLemmaGroupReport(
  input: LemmaGroupInput,
  prepared: PreparedPhrases,
): Omit<LemmaGroupReport, "save"> {
  const result = clusterByLemma(
    prepared.unique.map((entry, index) => ({
      keywordId: `p${index}`,
      phrase: entry.phrase,
    })),
    { method: input.method, dropStopwords: input.dropStopwords ?? true },
  );

  // Маска лидера не всегда маска фразы — берём маску из подготовки для точности.
  const maskByPhrase = new Map(prepared.unique.map((entry) => [entry.phrase, entry.mask]));
  const clusters = result.clusters.map((cluster) => ({
    ...cluster,
    mask: maskByPhrase.get(cluster.leaderPhrase) ?? cluster.mask,
  }));

  const clustered = clusters.reduce((sum, cluster) => sum + cluster.phrases.length, 0);
  const stats: LemmaGroupStats = {
    totalPhrases: input.phrases.length,
    uniquePhrases: prepared.unique.length,
    duplicates: prepared.duplicates,
    excluded: prepared.excluded.length,
    clustered,
    unclustered: result.unclustered.length,
    clusterCount: clusters.length,
    largestCluster: clusters.reduce((max, cluster) => Math.max(max, cluster.phrases.length), 0),
  };

  const notes: string[] = [
    "порог threshold (0..1) относится к SERP-кластеризации (F-T2); для lemma/mask " +
      "действует правило масок §17.1, порог не применяется",
  ];
  if (stats.unclustered > 0) {
    notes.push(`${stats.unclustered} фраз остались без лемм (стоп-слова или цифры) — см. unclustered`);
  }

  return {
    checkedAt: new Date().toISOString(),
    method: input.method,
    dropStopwords: input.dropStopwords ?? true,
    stats,
    clusters,
    unclustered: result.unclustered,
    excludedByMinus: prepared.excluded,
    notes,
  };
}

export interface LemmaGroupHandlerOptions {
  maxPhrases?: number;
}

function payloadStrings(payload: Record<string, unknown>, key: string): string[] {
  const value = payload[key];
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

export function createLemmaGroupHandler(
  store: DomainStore,
  options: LemmaGroupHandlerOptions = {},
): JobHandler {
  return {
    id: "lemma_group",
    kinds: ["lemma"],

    async handle(ctx: JobContext): Promise<HandlerResult> {
      const { payload } = ctx.job;
      const phrases = payloadStrings(payload, "phrases");
      if (phrases.length === 0) {
        throw new JobError("validation", "lemma_group: нужен непустой payload.phrases");
      }

      const method = payload.method === "mask" ? "mask" : "lemma";
      const minusWords = payloadStrings(payload, "minusWords");
      const saveAsSet = payload.saveAsSet !== false;
      const projectId = typeof payload.projectId === "string" && payload.projectId.length > 0
        ? payload.projectId
        : null;

      const prepared = preparePhrases(phrases, minusWords, {
        dropStopwords: true,
        maxPhrases: options.maxPhrases ?? DEFAULT_MAX_PHRASES,
      });
      const base = buildLemmaGroupReport(
        { phrases, method, minusWords, dropStopwords: true },
        prepared,
      );

      let save: LemmaGroupReport["save"] = {
        requested: saveAsSet,
        saved: false,
        setId: null,
        inserted: 0,
        reason: null,
      };

      if (!saveAsSet) {
        save.reason = "saveAsSet=false: набор не сохраняется";
      } else if (projectId === null) {
        save.reason = "нет projectId: набор не сохраняется (некуда писать)";
      } else {
        const maskByPhrase = new Map(prepared.unique.map((entry) => [entry.phrase, entry.mask]));
        const saved = await store.saveKeywordSet({
          projectId,
          name: `lemma_group ${base.checkedAt.slice(0, 10)}`,
          source: "manual",
          keywords: base.clusters.flatMap((cluster) =>
            cluster.phrases.map((phrase) => ({
              phrase,
              lemmaKey: maskByPhrase.get(phrase) ?? cluster.mask,
            })),
          ),
        });
        save = { requested: true, saved: true, setId: saved.setId, inserted: saved.inserted, reason: null };
      }

      const report: LemmaGroupReport = { ...base, save };
      await store.updateRunManifest(ctx.job.runId, { lemmaGroup: report });

      ctx.log.info("lemma group finished", {
        method,
        unique: report.stats.uniquePhrases,
        clusters: report.stats.clusterCount,
        excluded: report.stats.excluded,
        saved: report.save.saved,
        inserted: report.save.inserted,
      });

      return { completeness: 1 };
    },
  };
}
