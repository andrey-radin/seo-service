import { JobError } from "@seo/shared";
import {
  aggregateTodoTasks,
  analyzeLinkGraph,
  buildKeywordKeymap,
  detectCannibalization,
  type CannibalizationConflict,
  type CannibalizationKind,
  type KeywordKeymap,
  type LinkGraphReport,
  type TodoCandidate,
  type TodoTaskDraft,
} from "@seo/core";
import type { PositionSnapshotRow } from "@seo/db";
import type { DomainStore } from "./store";
import type { JobContext, JobHandler, HandlerResult } from "./types";

/**
 * F-T2-07 «Каннибализация и перелинковка» (§17.15–17.16).
 *
 * Работает только по уже собранным данным: срезы `positions`, назначенные
 * `keyword_targets` и граф последнего краула. Сети нет, кредитов нет — если
 * данных не хватает, это честно видно в отчёте, а не «добирается» запросами.
 */

export const CANNIBALIZATION_LIMITS = {
  minWindowDays: 1,
  maxWindowDays: 180,
  defaultWindowDays: 28,
  topDepth: 10,
  minRankingSwitches: 3,
  maxTodoTasks: 200,
} as const;

interface RuleConfig {
  impact: number;
  effort: number;
  title: (conflict: CannibalizationConflict) => string;
}

const RULE_CONFIG: Record<CannibalizationKind, RuleConfig> = {
  multi_url: {
    impact: 7,
    effort: 4,
    title: (conflict) =>
      `Каннибализация: «${conflict.phrase}» — ${conflict.urls.length} наших URL в ТОП`,
  },
  ranking_switch: {
    impact: 5,
    effort: 5,
    title: (conflict) => `Нестабильный лидер: «${conflict.phrase}» — ${conflict.detail}`,
  },
  multi_target: {
    impact: 8,
    effort: 3,
    title: (conflict) =>
      `Конфликт target: «${conflict.phrase}» — назначено ${conflict.urls.length} URL`,
  },
};

export interface CannibalizationReport {
  checkedAt: string;
  windowDays: number;
  topDepth: number;
  minRankingSwitches: number;
  keywordsScanned: number;
  snapshotsScanned: number;
  keywordsWithConflicts: number;
  conflicts: CannibalizationConflict[];
  counts: { multiUrl: number; rankingSwitch: number; multiTarget: number };
  todo: { total: number; persisted: number; tasks: TodoTaskDraft[] };
  /** Реестр «страница ↔ ключи»: SERP-факт и target-назначения вместе. */
  keymap: KeywordKeymap;
  linking: LinkGraphReport | null;
  linkingRunId: string | null;
  notes: string[];
}

export interface CannibalizationHandlerOptions {
  now?: () => Date;
  topDepth?: number;
  minRankingSwitches?: number;
  maxRecommendations?: number;
}

function clampWindow(raw: unknown): number {
  const value = typeof raw === "number" && Number.isFinite(raw) ? Math.trunc(raw) : NaN;
  if (Number.isNaN(value)) return CANNIBALIZATION_LIMITS.defaultWindowDays;
  return Math.min(
    CANNIBALIZATION_LIMITS.maxWindowDays,
    Math.max(CANNIBALIZATION_LIMITS.minWindowDays, value),
  );
}

/** Предпочтительный target фразы: primary → лидер последнего среза → первый наш URL. */
export function preferredTargets(
  conflicts: readonly CannibalizationConflict[],
  positions: readonly PositionSnapshotRow[],
  primaryByKeyword: ReadonlyMap<string, string>,
): string[] {
  const latestRanking = new Map<string, { date: string; url: string }>();
  for (const snapshot of positions) {
    if (!snapshot.rankingUrl) continue;
    const current = latestRanking.get(snapshot.keywordId);
    if (!current || snapshot.date >= current.date) {
      latestRanking.set(snapshot.keywordId, { date: snapshot.date, url: snapshot.rankingUrl });
    }
  }
  const result: string[] = [];
  for (const keywordId of new Set(conflicts.map((conflict) => conflict.keywordId))) {
    const url =
      primaryByKeyword.get(keywordId) ?? latestRanking.get(keywordId)?.url ?? null;
    if (url && !result.includes(url)) result.push(url);
  }
  return result;
}

function toTodoCandidates(conflicts: readonly CannibalizationConflict[]): TodoCandidate[] {
  return conflicts.map((conflict) => {
    const config = RULE_CONFIG[conflict.kind];
    return {
      ruleId: `cannibalization:${conflict.kind}`,
      severity: conflict.severity,
      scope: "url_group",
      scopeRef: conflict.keywordId,
      titleRu: config.title(conflict),
      affected: conflict.urls,
      impact: config.impact,
      effort: config.effort,
    };
  });
}

function countKinds(conflicts: readonly CannibalizationConflict[]): {
  multiUrl: number;
  rankingSwitch: number;
  multiTarget: number;
} {
  const counts = { multiUrl: 0, rankingSwitch: 0, multiTarget: 0 };
  for (const conflict of conflicts) {
    if (conflict.kind === "multi_url") counts.multiUrl += 1;
    else if (conflict.kind === "ranking_switch") counts.rankingSwitch += 1;
    else counts.multiTarget += 1;
  }
  return counts;
}

export function createCannibalizationHandler(
  store: DomainStore,
  options: CannibalizationHandlerOptions = {},
): JobHandler {
  return {
    id: "cannibalization",
    kinds: ["cannibalization"],

    async handle(ctx: JobContext): Promise<HandlerResult> {
      const { payload } = ctx.job;
      if (ctx.job.lane === "browser") {
        throw new JobError(
          "engine_unavailable",
          "cannibalization: браузерная джоба не нужна — инструмент работает по собранным данным",
        );
      }

      const projectId = typeof payload.projectId === "string" ? payload.projectId : "";
      if (projectId.length === 0) {
        throw new JobError("validation", "cannibalization: нужен payload.projectId");
      }
      const keywordSetId =
        typeof payload.keywordSetId === "string" && payload.keywordSetId.length > 0
          ? payload.keywordSetId
          : null;
      const windowDays = clampWindow(payload.windowDays);
      const topDepth = options.topDepth ?? CANNIBALIZATION_LIMITS.topDepth;
      const minRankingSwitches =
        options.minRankingSwitches ?? CANNIBALIZATION_LIMITS.minRankingSwitches;
      const now = options.now?.() ?? new Date();

      const [positions, targets] = await Promise.all([
        store.listPositionSnapshots({ projectId, windowDays, keywordSetId, now }),
        store.listProjectKeywordTargets(projectId, keywordSetId),
      ]);

      const detection = detectCannibalization({
        positions,
        targets,
        windowDays,
        topDepth,
        minRankingSwitches,
        now,
      });

      const notes = [...detection.notes];
      if (positions.length === 0) {
        notes.push(
          `за окно ${windowDays} дн. нет срезов позиций: каннибализацию считать не на чем`,
        );
      }
      if (targets.length === 0) {
        notes.push("целевые URL (keyword_targets) не назначены — признак multi_target не проверялся");
      }

      const drafts = aggregateTodoTasks(toTodoCandidates(detection.conflicts), {
        limit: CANNIBALIZATION_LIMITS.maxTodoTasks,
      });
      const persisted = await store.upsertTodoTasks({
        projectId,
        runId: ctx.job.runId,
        tasks: drafts.map((draft) => ({
          ...draft,
          sourceKind: "cannibalization",
          sourceRef: draft.scopeRef,
        })),
      });

      // Перелинковка — только если есть краул: без графа рекомендации были бы выдумкой.
      let linking: LinkGraphReport | null = null;
      let linkingRunId: string | null = null;
      const graph = await store.getLatestCrawlGraph(projectId);
      if (!graph || graph.pages.length === 0) {
        notes.push("краул не найден — рекомендации перелинковки не строились");
      } else {
        linkingRunId = graph.runId;
        const primaryByKeyword = new Map<string, string>();
        for (const target of targets) {
          if (target.isPrimary) primaryByKeyword.set(target.keywordId, target.url);
        }
        linking = analyzeLinkGraph({
          pages: graph.pages,
          links: graph.links,
          startUrl: graph.pages[0]?.url ?? null,
          targets: preferredTargets(detection.conflicts, positions, primaryByKeyword),
          ...(options.maxRecommendations !== undefined
            ? { maxRecommendations: options.maxRecommendations }
            : {}),
        });
        if (linking.orphans.length > 0) {
          notes.push(`страниц без входящих внутренних ссылок: ${linking.orphans.length}`);
        }
      }

      const keymap = buildKeywordKeymap({
        positions,
        targets,
        windowDays,
        topDepth,
        now,
      });

      const report: CannibalizationReport = {
        checkedAt: now.toISOString(),
        windowDays,
        topDepth,
        minRankingSwitches,
        keywordsScanned: detection.keywordsScanned,
        snapshotsScanned: detection.snapshotsScanned,
        keywordsWithConflicts: detection.keywordsWithConflicts,
        conflicts: detection.conflicts,
        counts: countKinds(detection.conflicts),
        todo: { total: drafts.length, persisted, tasks: drafts },
        keymap,
        linking,
        linkingRunId,
        notes,
      };
      await store.updateRunManifest(ctx.job.runId, { cannibalization: report });
      ctx.log.info("cannibalization finished", {
        keywords: report.keywordsScanned,
        conflicts: report.conflicts.length,
        todo: drafts.length,
        recommendations: linking?.recommendations.length ?? 0,
      });

      if (report.snapshotsScanned === 0 && targets.length === 0) {
        return { completeness: 0 };
      }
      return { completeness: 1 };
    },
  };
}
