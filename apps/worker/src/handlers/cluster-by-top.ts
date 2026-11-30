import { JobError } from "@seo/shared";
import {
  clusterByTop,
  type ClusteringResult,
  type TopCluster,
  type TopClusterInput,
} from "@seo/core";
import type { WordstatFrequencyRow } from "@seo/db";
import {
  collectSerpTarget,
  type SerpHandlerOptions,
  type SerpTarget,
  type SerpUnitReport,
} from "./serp-core";
import type { DomainStore } from "./store";
import type { JobContext, JobHandler, HandlerResult } from "./types";

/**
 * F-T2-08 «Кластеризация по ТОП» (§17.1).
 *
 * Одна unit-джоба на весь набор: union-find работает по объединению фраз, и
 * разбиение на части дало бы кластеры, зависящие от порядка джоб.
 *
 * Вход — набор фраз (`keywordSetId`), регион/движок/устройство и порог.
 * Выдача берётся из кэша 24ч, если он свежий; иначе — у провайдера SERP.
 * Фразы без ТОП (капча, квота, пустая выдача) уходят в bucket `unclustered`,
 * а результат помечается `partial` — это честнее, чем «докластеризовать» их
 * по одной фразе.
 *
 * Лидер кластера — максимальная частотность Wordstat (если частот нет —
 * алфавитный tie-break). Частоты читаются из глобального кэша `wordstat_results`
 * и не являются обязательными: без них кластеризация не ломается.
 */

export const CLUSTER_BY_TOP_LIMITS = {
  maxPhrases: 1_000,
  minThreshold: 1,
  maxThreshold: 10,
  defaultThreshold: 3,
  minDepth: 10,
  maxDepth: 100,
  defaultDepth: 10,
} as const;

export interface ClusterByTopCluster {
  leaderKeywordId: string;
  leaderPhrase: string;
  mainUrl: string | null;
  frequency: number | null;
  keywordIds: string[];
  phrases: string[];
}

export interface ClusterByTopReport {
  checkedAt: string;
  projectId: string;
  keywordSetId: string;
  method: "soft" | "hard";
  threshold: number;
  depth: number;
  region: string;
  device: string;
  engine: string;
  phrases: number;
  /** Фразы, по которым выдача реально получена. */
  withTop: number;
  unavailable: number;
  cached: number;
  status: "complete" | "partial";
  clusters: ClusterByTopCluster[];
  unclustered: string[];
  persisted: { clusters: number; items: number };
  notes: string[];
}

/** Порядок предпочтения частот: точная → фразовая → базовая → без типа. */
const FREQ_PRIORITY: Record<string, number> = {
  exact: 0,
  phrase: 1,
  base: 2,
  source_unspecified: 3,
};

/**
 * Одна частота на фразу: самый точный тип, затем самая свежая запись, затем
 * максимум показов. Регистронезависимо — Wordstat хранит фразу как вводили.
 */
export function bestFrequencies(
  rows: readonly WordstatFrequencyRow[],
): Map<string, number> {
  const best = new Map<string, { priority: number; collectedAt: number; shows: number }>();
  for (const row of rows) {
    const key = row.phrase.trim().toLowerCase();
    if (key.length === 0) continue;
    const priority = FREQ_PRIORITY[row.freqType] ?? 4;
    const collectedAt = row.collectedAt.getTime();
    const current = best.get(key);
    const better =
      current === undefined ||
      priority < current.priority ||
      (priority === current.priority && collectedAt > current.collectedAt) ||
      (priority === current.priority &&
        collectedAt === current.collectedAt &&
        row.shows > current.shows);
    if (better) best.set(key, { priority, collectedAt, shows: row.shows });
  }
  return new Map([...best].map(([key, value]) => [key, value.shows]));
}

function payloadString(payload: Record<string, unknown>, key: string): string | null {
  const value = payload[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function clampInt(raw: unknown, fallback: number, min: number, max: number): number {
  const value = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(value)));
}

function resolveDevice(raw: unknown): "desktop" | "mobile" | "tablet" {
  return raw === "mobile" || raw === "tablet" ? raw : "desktop";
}

/** Artifact reference из semantics: набор создаётся lemma-шагом во время run. */
async function resolveKeywordSetId(ctx: JobContext): Promise<string> {
  const direct = payloadString(ctx.job.payload, "keywordSetId");
  if (direct) return direct;

  const reference = payloadString(ctx.job.payload, "keywordSetIdRef");
  if (reference !== "lemmaGroup.save.setId") {
    throw new JobError("validation", "cluster_by_top: payload.keywordSetId обязателен");
  }
  const run = await ctx.queue.getRun(ctx.job.runId);
  const lemmaGroup = run?.manifest.lemmaGroup;
  if (lemmaGroup === null || typeof lemmaGroup !== "object") {
    throw new JobError("dependency_failed", "cluster_by_top: нет artifact lemmaGroup.save.setId");
  }
  const save = (lemmaGroup as Record<string, unknown>).save;
  const setId = save !== null && typeof save === "object"
    ? (save as Record<string, unknown>).setId
    : null;
  if (typeof setId !== "string" || setId.length === 0) {
    throw new JobError("dependency_failed", "cluster_by_top: lemmaGroup.save.setId пуст");
  }
  return setId;
}

export function createClusterByTopHandler(
  store: DomainStore,
  options: SerpHandlerOptions = {},
): JobHandler {
  return {
    id: "cluster-by-top",
    kinds: ["cluster_by_top"],

    async handle(ctx: JobContext): Promise<HandlerResult> {
      if (ctx.job.lane === "browser" && !options.fixtures) {
        throw new JobError(
          "engine_unavailable",
          "cluster_by_top: сбор через браузер (Playwright) ещё не реализован — нужен method=cloud",
        );
      }

      const payload = ctx.job.payload;
      const projectId = payloadString(payload, "projectId");
      if (!projectId) {
        throw new JobError("validation", "cluster_by_top: payload.projectId обязателен");
      }
      const keywordSetId = await resolveKeywordSetId(ctx);
      if (!keywordSetId) {
        throw new JobError("validation", "cluster_by_top: payload.keywordSetId обязателен");
      }
      const region = payloadString(payload, "region");
      if (!region) {
        throw new JobError("validation", "cluster_by_top: payload.region обязателен");
      }

      const method: "soft" | "hard" = payload.method === "hard" ? "hard" : "soft";
      const threshold = clampInt(
        payload.threshold,
        CLUSTER_BY_TOP_LIMITS.defaultThreshold,
        CLUSTER_BY_TOP_LIMITS.minThreshold,
        CLUSTER_BY_TOP_LIMITS.maxThreshold,
      );
      const depth = clampInt(
        payload.depth,
        CLUSTER_BY_TOP_LIMITS.defaultDepth,
        CLUSTER_BY_TOP_LIMITS.minDepth,
        CLUSTER_BY_TOP_LIMITS.maxDepth,
      );
      const engine = payload.engine === "google" ? "google" : "yandex";
      const device = resolveDevice(payload.device);
      const maxPhrases = options.maxQueries ?? CLUSTER_BY_TOP_LIMITS.maxPhrases;

      const rows = await store.listKeywordsBySet(keywordSetId, projectId, maxPhrases + 1);
      if (rows.length === 0) {
        throw new JobError(
          "validation",
          "cluster_by_top: в наборе нет фраз (или набор принадлежит другому проекту)",
        );
      }
      if (rows.length > maxPhrases) {
        throw new JobError(
          "validation",
          `cluster_by_top: слишком много фраз в наборе (${rows.length} > ${maxPhrases})`,
        );
      }

      const targets: SerpTarget[] = rows.map((row) => ({
        query: row.phrase,
        engine,
        region,
        device,
        depth,
        domain: null,
        projectId,
      }));

      const reports: SerpUnitReport[] = [];
      const entries: TopClusterInput[] = [];
      let unavailable = 0;
      let cached = 0;

      for (let index = 0; index < targets.length; index += 1) {
        if (ctx.signal.aborted) {
          throw new JobError("cancelled", "cluster_by_top aborted between queries");
        }
        const target = targets[index]!;
        const row = rows[index]!;
        const report = await collectSerpTarget(ctx, store, target, options);
        reports.push(report);
        if (report.cached) cached += 1;
        if (report.status === "unavailable") unavailable += 1;

        const top =
          report.status === "unavailable"
            ? []
            : report.organic.slice(0, depth).map((result) => result.url);
        entries.push({
          keywordId: row.keywordId,
          phrase: row.phrase,
          top,
          frequency: null,
        });
      }

      if (unavailable === reports.length && reports.length > 0) {
        throw new JobError(
          "source_unavailable",
          reports[0]?.error ?? "cluster_by_top: выдача недоступна по всем фразам",
        );
      }

      const frequencyRows = await store.listWordstatFrequencies({
        phrases: rows.map((row) => row.phrase),
        region,
      });
      const frequencyByPhrase = bestFrequencies(frequencyRows);
      for (const entry of entries) {
        entry.frequency = frequencyByPhrase.get(entry.phrase.trim().toLowerCase()) ?? null;
      }

      const result: ClusteringResult<TopCluster> = clusterByTop(entries, {
        method,
        threshold,
        depth,
      });
      const frequencyByKeywordId = new Map(
        entries.map((entry) => [entry.keywordId, entry.frequency ?? null]),
      );
      const keywordIdByPhrase = new Map(rows.map((row) => [row.phrase, row.keywordId]));

      const clusters: ClusterByTopCluster[] = result.clusters.map((cluster) => ({
        leaderKeywordId: cluster.leaderKeywordId,
        leaderPhrase: cluster.leaderPhrase,
        mainUrl: cluster.mainUrl,
        frequency: frequencyByKeywordId.get(cluster.leaderKeywordId) ?? null,
        keywordIds: [...cluster.keywordIds],
        phrases: [...cluster.phrases],
      }));

      // Bucket unclustered — отдельная строка clusters со status=partial:
      // у него нет порога, а его элементы помечены itemStatus=unclustered.
      const bucketIds = result.unclustered
        .map((phrase) => keywordIdByPhrase.get(phrase))
        .filter((id): id is string => id !== undefined);
      const persisted = await store.replaceClusters({
        projectId,
        setId: keywordSetId,
        method,
        region,
        engine,
        clusters: [
          ...result.clusters.map((cluster) => ({
            method,
            threshold,
            status: "complete" as const,
            keywordIds: cluster.keywordIds,
            itemStatus: "clustered" as const,
          })),
          ...(bucketIds.length > 0
            ? [
                {
                  method,
                  threshold: null,
                  status: "partial" as const,
                  keywordIds: bucketIds,
                  itemStatus: "unclustered" as const,
                },
              ]
            : []),
        ],
      });

      const notes: string[] = [
        `кластеризация ${method}: пересечение TOP-${depth} ≥ ${threshold}`,
        "лидер — максимальная частотность Wordstat; при равенстве — алфавитный порядок",
        `регион/движок/устройство — из входа инструмента: ${region}/${engine}/${device}`,
      ];
      if (result.unclustered.length > 0) {
        notes.push(
          `${result.unclustered.length} фраз без ТОП (капча/квота/пустая выдача) — в bucket unclustered, статус partial`,
        );
      }
      if (unavailable > 0) {
        notes.push(`выдача недоступна по ${unavailable} из ${reports.length} фраз`);
      }
      if (cached > 0) {
        notes.push(`из кэша 24ч взято выдач: ${cached} из ${reports.length}`);
      }
      if (frequencyByPhrase.size === 0) {
        notes.push("частот Wordstat нет: лидер выбран по алфавиту, а не по частоте");
      }

      const withTop = reports.length - unavailable;
      const report: ClusterByTopReport = {
        checkedAt: (options.now?.() ?? new Date()).toISOString(),
        projectId,
        keywordSetId,
        method,
        threshold,
        depth,
        region,
        device,
        engine,
        phrases: rows.length,
        withTop,
        unavailable,
        cached,
        status: result.status,
        clusters,
        unclustered: [...result.unclustered],
        persisted,
        notes,
      };
      await store.updateRunManifest(ctx.job.runId, { clusterByTop: report });

      ctx.log.info("cluster by top finished", {
        phrases: rows.length,
        clusters: clusters.length,
        unclustered: result.unclustered.length,
        cached,
        unavailable,
        persistedClusters: persisted.clusters,
      });

      return {
        completeness: reports.length === 0 ? 0 : withTop / reports.length,
      };
    },
  };
}
