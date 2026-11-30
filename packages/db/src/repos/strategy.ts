import { createHash } from "node:crypto";
import { and, asc, desc, eq, gt, gte, inArray, isNull, lt, ne, or, sql } from "drizzle-orm";
import type { Database } from "../client";
import { currentWorkspaceId } from "../client";
import {
  contentFacts,
  contentGateResults,
  contentItems,
  contentSchedules,
  contentVersions,
  findings,
  projects,
  publications,
  runs,
  strategyRecommendations,
} from "../schema/index";
import { assertProjectAccess, NotFoundError, type Actor } from "./access";
import { ContentValidationError, stableJson } from "./content";
import { getCreditsState, mskDate } from "./credits";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FAILURE_WINDOW_DAYS = 30;
const RECOMMENDATION_TTL_MS = 7 * 24 * 60 * 60_000;

export class StrategyValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StrategyValidationError";
  }
}

export interface StrategyEvidenceItem {
  id: string;
  status: string;
  updatedAt: Date;
}

export interface StrategyGateEvidence {
  id: string;
  itemId: string;
  gateId: string;
  status: string;
}

export interface StrategyFactEvidence {
  id: string;
  itemId: string;
  status: "unsupported" | "unverified" | "stale";
}

export interface StrategyRunEvidence {
  id: string;
  createdAt: Date;
}

export interface StrategyPublicationEvidence {
  id: string;
  itemId: string;
  createdAt: Date;
}

export interface StrategyFacts {
  blockedItems: StrategyEvidenceItem[];
  failedItems: StrategyEvidenceItem[];
  approvedItems: StrategyEvidenceItem[];
  scheduledReleaseItems: string[];
  gateFailures: StrategyGateEvidence[];
  factIssues: StrategyFactEvidence[];
  failedRuns: StrategyRunEvidence[];
  failedPublications: StrategyPublicationEvidence[];
  credits: { date: string; used: number; reserved: number; dailyLimit: number; available: number } | null;
  failureWindowDays: number;
}

export interface StrategyDraft {
  itemId: string | null;
  type: string;
  priority: 1 | 2 | 3;
  title: string;
  rationale: string;
  evidenceRefs: string[];
  data: Record<string, unknown> & { recommendationKey: string };
}

function uniqueRefs(refs: string[], limit = 50): string[] {
  return [...new Set(refs)].slice(0, limit);
}

/** Pure deterministic policy. Every statement below is backed by supplied DB rows. */
export function buildStrategyRecommendations(facts: StrategyFacts): StrategyDraft[] {
  const drafts: StrategyDraft[] = [];
  const blocked = facts.blockedItems.filter((item) => !facts.gateFailures.some((gate) => gate.itemId === item.id));
  if (blocked.length > 0) {
    drafts.push({
      itemId: null,
      type: "resolve_blocked_content",
      priority: 1,
      title: "Разобрать заблокированные материалы",
      rationale: `В проекте ${blocked.length} материалов(а/ов) со статусом blocked и без отдельной рекомендации по результату gate.`,
      evidenceRefs: uniqueRefs(blocked.map((item) => `content-item:${item.id}`)),
      data: {
        recommendationKey: "resolve-blocked-content",
        observedCount: blocked.length,
        sampleItemIds: blocked.slice(0, 20).map((item) => item.id),
        generatedFrom: ["content_items.status=blocked"],
      },
    });
  }

  const gatedItems = new Map<string, StrategyGateEvidence[]>();
  for (const gate of facts.gateFailures) {
    const list = gatedItems.get(gate.itemId) ?? [];
    list.push(gate);
    gatedItems.set(gate.itemId, list);
  }
  for (const [itemId, gates] of gatedItems) {
    drafts.push({
      itemId,
      type: "resolve_blocking_gate",
      priority: 1,
      title: "Устранить блокирующий gate",
      rationale: `Для материала зафиксированы блокирующие результаты gate: ${gates.map((gate) => gate.gateId).join(", ")}.`,
      evidenceRefs: uniqueRefs([
        ...gates.map((gate) => `gate:${gate.id}`),
        `content-item:${itemId}`,
      ]),
      data: {
        recommendationKey: `resolve-blocking-gate:${itemId}`,
        observedCount: gates.length,
        gateIds: gates.map((gate) => gate.gateId),
        statuses: gates.map((gate) => gate.status),
        generatedFrom: ["content_gate_results.blocking=true"],
      },
    });
  }

  const failedItems = new Map<string, StrategyEvidenceItem[]>();
  for (const item of facts.failedItems) {
    const list = failedItems.get(item.id) ?? [];
    list.push(item);
    failedItems.set(item.id, list);
  }
  for (const [itemId] of failedItems) {
    drafts.push({
      itemId,
      type: "recover_failed_content",
      priority: 1,
      title: "Повторить производство материала после ошибки",
      rationale: "Материал находится в статусе failed. Сначала проверьте последний run и gate, затем повторите content_produce.",
      evidenceRefs: [`content-item:${itemId}`],
      data: { recommendationKey: `recover-failed-content:${itemId}`, generatedFrom: ["content_items.status=failed"] },
    });
  }

  const factsByItem = new Map<string, StrategyFactEvidence[]>();
  for (const fact of facts.factIssues) {
    const list = factsByItem.get(fact.itemId) ?? [];
    list.push(fact);
    factsByItem.set(fact.itemId, list);
  }
  for (const [itemId, issues] of factsByItem) {
    const counts = { unsupported: 0, unverified: 0, stale: 0 };
    for (const issue of issues) counts[issue.status] += 1;
    drafts.push({
      itemId,
      type: "verify_content_facts",
      priority: 2,
      title: "Проверить факты текущей версии",
      rationale: `В текущей версии: unsupported=${counts.unsupported}, unverified=${counts.unverified}, stale=${counts.stale}.`,
      evidenceRefs: uniqueRefs([
        ...issues.map((issue) => `content-fact:${issue.id}`),
        `content-item:${itemId}`,
      ]),
      data: {
        recommendationKey: `verify-content-facts:${itemId}`,
        observedCount: issues.length,
        counts,
        factIds: issues.slice(0, 20).map((issue) => issue.id),
        generatedFrom: ["content_facts.status in (unsupported,unverified,stale)", "current item version only"],
      },
    });
  }

  const ready = facts.approvedItems.filter((item) => !facts.scheduledReleaseItems.includes(item.id));
  if (ready.length > 0) {
    drafts.push({
      itemId: null,
      type: "schedule_approved_release",
      priority: 2,
      title: "Запланировать выпуск одобренных материалов",
      rationale: `${ready.length} одобренных материалов(а/ов) не имеют активного release-расписания.`,
      evidenceRefs: uniqueRefs(ready.map((item) => `content-item:${item.id}`)),
      data: {
        recommendationKey: "schedule-approved-release",
        observedCount: ready.length,
        sampleItemIds: ready.slice(0, 20).map((item) => item.id),
        generatedFrom: ["content_items.status=approved", "no active content_release schedule"],
      },
    });
  }

  if (facts.failedRuns.length > 0) {
    drafts.push({
      itemId: null,
      type: "investigate_run_failures",
      priority: 1,
      title: "Разобрать повторяющиеся ошибки запусков",
      rationale: `За последние ${facts.failureWindowDays} дней найдено ${facts.failedRuns.length} запусков в статусе failed/cancelled.`,
      evidenceRefs: uniqueRefs(facts.failedRuns.map((run) => `run:${run.id}`)),
      data: {
        recommendationKey: "investigate-run-failures",
        observedCount: facts.failedRuns.length,
        failureWindowDays: facts.failureWindowDays,
        sampleRunIds: facts.failedRuns.slice(0, 20).map((run) => run.id),
        generatedFrom: ["runs.status in (failed,cancelled)"],
      },
    });
  }

  const failedByItem = new Map<string, StrategyPublicationEvidence[]>();
  for (const publication of facts.failedPublications) {
    const list = failedByItem.get(publication.itemId) ?? [];
    list.push(publication);
    failedByItem.set(publication.itemId, list);
  }
  for (const [itemId, failures] of failedByItem) {
    drafts.push({
      itemId,
      type: "recover_failed_publication",
      priority: 1,
      title: "Исправить ошибку публикации",
      rationale: `Для материала найдено ${failures.length} недавних публикаций со статусом failed.`,
      evidenceRefs: uniqueRefs(failures.map((publication) => `publication:${publication.id}`)),
      data: {
        recommendationKey: `recover-failed-publication:${itemId}`,
        observedCount: failures.length,
        publicationIds: failures.slice(0, 20).map((publication) => publication.id),
        generatedFrom: ["publications.status=failed"],
      },
    });
  }

  if (facts.credits && facts.credits.available <= 0) {
    drafts.push({
      itemId: null,
      type: "restore_credit_capacity",
      priority: 1,
      title: "Пополнить или освободить дневной лимит кредитов",
      rationale: `На ${facts.credits.date} доступно ${facts.credits.available} кредитов: used=${facts.credits.used}, reserved=${facts.credits.reserved}, limit=${facts.credits.dailyLimit}.`,
      evidenceRefs: [`credits:${facts.credits.date}`],
      data: {
        recommendationKey: `restore-credit-capacity:${facts.credits.date}`,
        credits: facts.credits,
        generatedFrom: ["credits.available<=0"],
      },
    });
  }

  return drafts.sort((left, right) => left.priority - right.priority
    || left.data.recommendationKey.localeCompare(right.data.recommendationKey));
}

function scopedWorkspace(workspaceId: string): string {
  if (!UUID_RE.test(workspaceId) || currentWorkspaceId() !== workspaceId) {
    throw new StrategyValidationError("Strategy operation requires matching workspace scope");
  }
  return workspaceId;
}

export async function generateStrategyRecommendations(
  db: Database,
  actor: Actor,
  input: { workspaceId: string; projectId: string; now?: Date },
): Promise<{ projectId: string; created: number; updated: number; unchanged: number }> {
  const workspaceId = scopedWorkspace(input.workspaceId);
  if (!UUID_RE.test(actor.userId) || actor.workspaceId !== workspaceId) {
    throw new StrategyValidationError("Invalid strategy actor");
  }
  if (!UUID_RE.test(input.projectId)) throw new NotFoundError("Project not found");
  const now = input.now ?? new Date();
  if (!Number.isFinite(now.getTime())) throw new StrategyValidationError("now is invalid");
  const windowStart = new Date(now.getTime() - FAILURE_WINDOW_DAYS * 24 * 60 * 60_000);
  const expiresAt = new Date(now.getTime() + RECOMMENDATION_TTL_MS);

  return db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    // The lock serializes generators for one project, so data.recommendationKey
    // behaves as an idempotency key even without a new unique index/migration.
    const [lockedProject] = await tx.select().from(projects)
      .where(and(eq(projects.id, input.projectId), eq(projects.workspaceId, workspaceId)))
      .limit(1).for("update");
    if (!lockedProject) throw new NotFoundError("Project not found");
    const project = await assertProjectAccess(tx, actor, input.projectId);

    const items = await tx.select({
      id: contentItems.id,
      status: contentItems.status,
      updatedAt: contentItems.updatedAt,
      draftVersionId: contentItems.draftVersionId,
      liveVersionId: contentItems.liveVersionId,
    }).from(contentItems)
      .where(and(eq(contentItems.workspaceId, workspaceId), eq(contentItems.projectId, input.projectId)))
      .orderBy(asc(contentItems.updatedAt)).limit(2_000);
    const itemIds = items.map((item) => item.id);
    const currentVersionIds = [...new Set(items.flatMap((item) => [item.draftVersionId, item.liveVersionId])
      .filter((value): value is string => value !== null))];

    const gateFailures = currentVersionIds.length === 0 ? [] : await tx.select({
      id: contentGateResults.id,
      itemId: contentGateResults.itemId,
      gateId: contentGateResults.gateId,
      status: contentGateResults.status,
    }).from(contentGateResults).where(and(
      eq(contentGateResults.workspaceId, workspaceId),
      inArray(contentGateResults.itemId, itemIds),
      inArray(contentGateResults.versionId, currentVersionIds),
      eq(contentGateResults.blocking, true),
      inArray(contentGateResults.status, ["fail", "error"]),
    )).orderBy(asc(contentGateResults.createdAt)).limit(2_000);
    const factIssues = currentVersionIds.length === 0 ? [] : await tx.select({
      id: contentFacts.id,
      itemId: contentFacts.itemId,
      status: contentFacts.status,
    }).from(contentFacts).where(and(
      eq(contentFacts.workspaceId, workspaceId),
      inArray(contentFacts.itemId, itemIds),
      inArray(contentFacts.versionId, currentVersionIds),
      inArray(contentFacts.status, ["unsupported", "unverified", "stale"]),
    )).orderBy(asc(contentFacts.createdAt)).limit(5_000);
    const failedRuns = await tx.select({ id: runs.id, createdAt: runs.createdAt }).from(runs).where(and(
      eq(runs.projectId, input.projectId),
      inArray(runs.status, ["failed", "cancelled"]),
      sql`${runs.createdAt} >= ${windowStart}`,
    )).orderBy(desc(runs.createdAt)).limit(500);
    const failedPublications = itemIds.length === 0 ? [] : await tx.select({
      id: publications.id,
      itemId: publications.itemId,
      createdAt: publications.createdAt,
    }).from(publications).where(and(
      eq(publications.workspaceId, workspaceId),
      inArray(publications.itemId, itemIds),
      eq(publications.status, "failed"),
      sql`${publications.createdAt} >= ${windowStart}`,
    )).orderBy(desc(publications.createdAt)).limit(500);
    const scheduledReleaseItems = itemIds.length === 0 ? [] : await tx.select({ itemId: contentSchedules.itemId }).from(contentSchedules).where(and(
      eq(contentSchedules.workspaceId, workspaceId),
      eq(contentSchedules.projectId, input.projectId),
      eq(contentSchedules.kind, "content_release"),
      inArray(contentSchedules.status, ["active", "paused"]),
      sql`${contentSchedules.itemId} is not null`,
      inArray(contentSchedules.itemId, itemIds),
    )).limit(2_000);
    const creditsState = await getCreditsState(tx, project.ownerId, mskDate(now));

    const facts: StrategyFacts = {
      blockedItems: items.filter((item) => item.status === "blocked").map(({ id, status, updatedAt }) => ({ id, status, updatedAt })),
      failedItems: items.filter((item) => item.status === "failed").map(({ id, status, updatedAt }) => ({ id, status, updatedAt })),
      approvedItems: items.filter((item) => item.status === "approved").map(({ id, status, updatedAt }) => ({ id, status, updatedAt })),
      scheduledReleaseItems: scheduledReleaseItems.map((row) => row.itemId!),
      gateFailures,
      factIssues: factIssues.map((row) => ({ ...row, status: row.status as StrategyFactEvidence["status"] })),
      failedRuns,
      failedPublications,
      credits: creditsState,
      failureWindowDays: FAILURE_WINDOW_DAYS,
    };
    const drafts = buildStrategyRecommendations(facts);
    if (drafts.length === 0) return { projectId: input.projectId, created: 0, updated: 0, unchanged: 0 };

    const keys = drafts.map((draft) => draft.data.recommendationKey);
    const existing = await tx.select().from(strategyRecommendations).where(and(
      eq(strategyRecommendations.workspaceId, workspaceId),
      eq(strategyRecommendations.projectId, input.projectId),
      or(...keys.map((key) => sql`${strategyRecommendations.data}->>'recommendationKey' = ${key}`)),
    ));
    const byKey = new Map(existing.map((row) => [String(row.data.recommendationKey ?? ""), row]));
    let created = 0;
    let updated = 0;
    let unchanged = 0;

    for (const draft of drafts) {
      const current = byKey.get(draft.data.recommendationKey);
      if (current && current.status !== "open") {
        unchanged += 1;
        continue;
      }
      const data = { ...draft.data, generatedAt: now.toISOString(), expiresAt: expiresAt.toISOString() };
      if (current) {
        const same = current.title === draft.title && current.rationale === draft.rationale
          && current.priority === draft.priority && current.itemId === draft.itemId
          && JSON.stringify(current.evidenceRefs) === JSON.stringify(draft.evidenceRefs)
          && JSON.stringify(current.data) === JSON.stringify(data)
          && current.expiresAt?.getTime() === expiresAt.getTime();
        if (same) {
          unchanged += 1;
          continue;
        }
        const [row] = await tx.update(strategyRecommendations).set({
          itemId: draft.itemId,
          type: draft.type,
          priority: draft.priority,
          title: draft.title,
          rationale: draft.rationale,
          evidenceRefs: draft.evidenceRefs,
          data,
          expiresAt,
          updatedAt: now,
        }).where(and(
          eq(strategyRecommendations.id, current.id),
          eq(strategyRecommendations.workspaceId, workspaceId),
          eq(strategyRecommendations.status, "open"),
        )).returning({ id: strategyRecommendations.id });
        if (row) updated += 1;
      } else {
        await tx.insert(strategyRecommendations).values({
          workspaceId,
          projectId: input.projectId,
          itemId: draft.itemId,
          type: draft.type,
          priority: draft.priority,
          title: draft.title,
          rationale: draft.rationale,
          evidenceRefs: draft.evidenceRefs,
          data,
          status: "open",
          expiresAt,
        });
        created += 1;
      }
    }
    return { projectId: input.projectId, created, updated, unchanged };
  });
}

export function isStrategyRecommendationExpired(
  recommendation: Pick<typeof strategyRecommendations.$inferSelect, "status" | "expiresAt">,
  now: Date,
): boolean {
  return recommendation.status === "open" && recommendation.expiresAt !== null
    && recommendation.expiresAt.getTime() <= now.getTime();
}

export async function listStrategyRecommendations(
  db: Database,
  actor: Actor,
  input: {
    workspaceId: string;
    projectId: string;
    includeClosed?: boolean;
    includeExpired?: boolean;
    now?: Date;
    limit?: number;
  },
): Promise<Array<typeof strategyRecommendations.$inferSelect>> {
  const workspaceId = scopedWorkspace(input.workspaceId);
  if (actor.workspaceId !== workspaceId || !UUID_RE.test(actor.userId)) throw new StrategyValidationError("Invalid strategy actor");
  await assertProjectAccess(db, actor, input.projectId);
  const now = input.now ?? new Date();
  if (!Number.isFinite(now.getTime())) throw new StrategyValidationError("now is invalid");
  const conditions = [
    eq(strategyRecommendations.workspaceId, workspaceId),
    eq(strategyRecommendations.projectId, input.projectId),
  ];
  if (!input.includeClosed) conditions.push(eq(strategyRecommendations.status, "open"));
  if (!input.includeExpired) {
    // Expiry is a query-time property, not an invented `expired` status. Human
    // decisions (accepted/dismissed/done) remain visible even after their TTL.
    conditions.push(or(
      isNull(strategyRecommendations.expiresAt),
      gt(strategyRecommendations.expiresAt, now),
      ne(strategyRecommendations.status, "open"),
    )!);
  }
  return db.select().from(strategyRecommendations).where(and(...conditions))
    .orderBy(asc(strategyRecommendations.priority), desc(strategyRecommendations.updatedAt))
    .limit(Math.min(Math.max(input.limit ?? 100, 1), 500));
}

export interface DuplicateAuditVersion {
  workspaceId: string;
  projectId: string;
  itemId: string;
  slug: string;
  primaryUrl: string | null;
  itemStatus: string;
  versionId: string;
  versionNo: number;
  stage: string;
  schemaVersion: string;
  content: unknown;
}

export interface DuplicateAuditVersionQuery {
  projectId: string;
  maxItems: number;
  sourceItemId?: string;
  sourceVersionId?: string;
}

/** Select current draft/live versions only; every predicate is tenant/project scoped. */
export async function listDuplicateAuditVersions(
  db: Database,
  actor: Actor,
  input: DuplicateAuditVersionQuery,
): Promise<{ versions: DuplicateAuditVersion[]; truncated: boolean }> {
  if (!actor.workspaceId || currentWorkspaceId() !== actor.workspaceId
    || !Number.isInteger(input.maxItems) || input.maxItems < 2 || input.maxItems > 500) {
    throw new ContentValidationError("Invalid duplicate audit scope");
  }
  if (Boolean(input.sourceItemId) !== Boolean(input.sourceVersionId)) {
    throw new ContentValidationError("Duplicate audit source item/version must be supplied together");
  }
  await assertProjectAccess(db, actor, input.projectId);

  let source: DuplicateAuditVersion | undefined;
  if (input.sourceItemId && input.sourceVersionId) {
    const [sourceItem] = await db.select().from(contentItems).where(and(
      eq(contentItems.id, input.sourceItemId),
      eq(contentItems.projectId, input.projectId),
      eq(contentItems.workspaceId, actor.workspaceId),
      eq(contentItems.kind, "article"),
      ne(contentItems.status, "archived"),
    )).limit(1);
    if (!sourceItem) throw new ContentValidationError("Duplicate audit source item is outside the project");
    const currentSourceVersionIds = [sourceItem.draftVersionId, sourceItem.liveVersionId]
      .filter((id): id is string => id !== null);
    if (currentSourceVersionIds.length === 0 || !currentSourceVersionIds.includes(input.sourceVersionId)) {
      throw new ContentValidationError("Duplicate audit source is not a current item version");
    }
    const [sourceVersion] = await db.select().from(contentVersions).where(and(
      eq(contentVersions.id, input.sourceVersionId),
      eq(contentVersions.itemId, input.sourceItemId),
      eq(contentVersions.workspaceId, actor.workspaceId),
    )).limit(1);
    if (!sourceVersion) throw new ContentValidationError("Duplicate audit source is not a current item version");
    source = {
      workspaceId: sourceItem.workspaceId,
      projectId: sourceItem.projectId,
      itemId: sourceItem.id,
      slug: sourceItem.slug,
      primaryUrl: sourceItem.primaryUrl,
      itemStatus: sourceItem.status,
      versionId: sourceVersion.id,
      versionNo: sourceVersion.versionNo,
      stage: sourceVersion.stage,
      schemaVersion: sourceVersion.schemaVersion,
      content: sourceVersion.content,
    };
  }

  const itemConditions = [
    eq(contentItems.projectId, input.projectId),
    eq(contentItems.workspaceId, actor.workspaceId),
    eq(contentItems.kind, "article"),
    ne(contentItems.status, "archived"),
  ];
  if (source) itemConditions.push(ne(contentItems.id, source.itemId));
  const items = await db.select().from(contentItems).where(and(...itemConditions))
    .orderBy(asc(contentItems.updatedAt), asc(contentItems.id)).limit(input.maxItems + 1);
  const truncated = items.length > input.maxItems;
  const selectedItems = items.slice(0, input.maxItems);
  if (selectedItems.length === 0) return { versions: source ? [source] : [], truncated };

  const currentVersionIds = [...new Set(selectedItems.flatMap((item) =>
    [item.draftVersionId, item.liveVersionId].filter((id): id is string => Boolean(id)),
  ))];
  if (currentVersionIds.length === 0) return { versions: source ? [source] : [], truncated };
  const versions = await db.select().from(contentVersions).where(and(
    eq(contentVersions.workspaceId, actor.workspaceId),
    inArray(contentVersions.id, currentVersionIds),
  ));
  const byId = new Map(versions.map((version) => [version.id, version]));
  const rows: DuplicateAuditVersion[] = [];
  for (const item of selectedItems) {
    const versionId = item.draftVersionId ?? item.liveVersionId;
    if (!versionId) continue;
    const version = byId.get(versionId);
    if (!version || version.itemId !== item.id || version.workspaceId !== actor.workspaceId) continue;
    rows.push({
      workspaceId: item.workspaceId,
      projectId: item.projectId,
      itemId: item.id,
      slug: item.slug,
      primaryUrl: item.primaryUrl,
      itemStatus: item.status,
      versionId: version.id,
      versionNo: version.versionNo,
      stage: version.stage,
      schemaVersion: version.schemaVersion,
      content: version.content,
    });
  }
  return { versions: source ? [source, ...rows] : rows, truncated };
}

export interface GrowthGateEvidence {
  workspaceId: string;
  projectId: string;
  id: string;
  itemId: string;
  versionId: string;
  gateId: string;
  status: "fail" | "error";
  evaluatorVersion: string;
  evidenceRefs: string[];
  createdAt: Date;
}

export interface GrowthPublicationEvidence {
  workspaceId: string;
  projectId: string;
  id: string;
  itemId: string;
  versionId: string;
  operation: string;
  status: string;
  error: string | null;
  liveVerifiedAt: Date | null;
  publishedAt: Date | null;
  updatedAt: Date;
}

export interface GrowthFindingEvidence {
  workspaceId: string;
  projectId: string;
  id: string;
  runId: string;
  ruleId: string;
  severity: string;
  url: string | null;
  evidenceRefs: string[];
  createdAt: Date;
}

export interface GrowthEvidenceSnapshot {
  gates: GrowthGateEvidence[];
  publications: GrowthPublicationEvidence[];
  findings: GrowthFindingEvidence[];
  truncated: { gates: boolean; publications: boolean; findings: boolean };
}

const GROWTH_EVIDENCE_ROW_LIMIT = 500;

/** Read-only evidence snapshot used by the deterministic growth_advice tool. */
export async function readGrowthEvidence(
  db: Database,
  actor: Actor,
  input: { projectId: string; now: Date; lookbackDays: number; stalePublicationDays: number },
): Promise<GrowthEvidenceSnapshot> {
  if (!actor.workspaceId || currentWorkspaceId() !== actor.workspaceId
    || !Number.isInteger(input.lookbackDays) || input.lookbackDays < 1 || input.lookbackDays > 365
    || !Number.isInteger(input.stalePublicationDays) || input.stalePublicationDays < 1 || input.stalePublicationDays > 365
    || !Number.isFinite(input.now.getTime())) {
    throw new ContentValidationError("Invalid growth evidence window");
  }
  await assertProjectAccess(db, actor, input.projectId);
  const since = new Date(input.now.getTime() - input.lookbackDays * 86_400_000);
  const staleBefore = new Date(input.now.getTime() - input.stalePublicationDays * 86_400_000);
  const gateRows = await db.select({
    workspaceId: contentGateResults.workspaceId,
    projectId: contentItems.projectId,
    id: contentGateResults.id,
    itemId: contentGateResults.itemId,
    versionId: contentGateResults.versionId,
    gateId: contentGateResults.gateId,
    status: contentGateResults.status,
    evaluatorVersion: contentGateResults.evaluatorVersion,
    evidenceRefs: contentGateResults.evidenceRefs,
    createdAt: contentGateResults.createdAt,
  }).from(contentGateResults)
    .innerJoin(contentItems, and(
      eq(contentItems.id, contentGateResults.itemId),
      eq(contentItems.workspaceId, contentGateResults.workspaceId),
    ))
    .innerJoin(contentVersions, and(
      eq(contentVersions.id, contentGateResults.versionId),
      eq(contentVersions.itemId, contentGateResults.itemId),
      eq(contentVersions.workspaceId, contentGateResults.workspaceId),
    ))
    .where(and(
      eq(contentGateResults.workspaceId, actor.workspaceId),
      eq(contentItems.projectId, input.projectId),
      eq(contentGateResults.blocking, true),
      or(eq(contentGateResults.status, "fail"), eq(contentGateResults.status, "error")),
      or(eq(contentVersions.id, contentItems.draftVersionId), eq(contentVersions.id, contentItems.liveVersionId)),
    ))
    .orderBy(desc(contentGateResults.createdAt), asc(contentGateResults.id))
    .limit(GROWTH_EVIDENCE_ROW_LIMIT + 1);
  const publicationRows = await db.select({
    workspaceId: publications.workspaceId,
    projectId: contentItems.projectId,
    id: publications.id,
    itemId: publications.itemId,
    versionId: publications.versionId,
    operation: publications.operation,
    status: publications.status,
    error: publications.error,
    liveVerifiedAt: publications.liveVerifiedAt,
    publishedAt: publications.publishedAt,
    updatedAt: publications.updatedAt,
  }).from(publications)
    .innerJoin(contentItems, and(
      eq(contentItems.id, publications.itemId),
      eq(contentItems.workspaceId, publications.workspaceId),
    ))
    .innerJoin(contentVersions, and(
      eq(contentVersions.id, publications.versionId),
      eq(contentVersions.itemId, publications.itemId),
      eq(contentVersions.workspaceId, publications.workspaceId),
    ))
    .where(and(
      eq(publications.workspaceId, actor.workspaceId),
      eq(contentItems.projectId, input.projectId),
      or(
        eq(publications.status, "failed"),
        and(
          eq(publications.status, "published"),
          or(isNull(publications.liveVerifiedAt), lt(publications.liveVerifiedAt, staleBefore)),
        ),
      ),
    ))
    .orderBy(desc(publications.updatedAt), asc(publications.id))
    .limit(GROWTH_EVIDENCE_ROW_LIMIT + 1);
  const findingRows = await db.select({
    workspaceId: projects.workspaceId,
    projectId: runs.projectId,
    id: findings.id,
    runId: findings.runId,
    ruleId: findings.ruleId,
    severity: findings.severity,
    url: findings.url,
    evidenceRefs: findings.evidenceRefs,
    createdAt: findings.createdAt,
  }).from(findings)
    .innerJoin(runs, eq(runs.id, findings.runId))
    .innerJoin(projects, eq(projects.id, runs.projectId))
    .where(and(
      eq(runs.projectId, input.projectId),
      eq(projects.workspaceId, actor.workspaceId),
      gte(findings.createdAt, since),
      or(eq(findings.severity, "critical"), eq(findings.severity, "warning")),
    ))
    .orderBy(desc(findings.createdAt), asc(findings.id))
    .limit(GROWTH_EVIDENCE_ROW_LIMIT + 1);
  return {
    gates: gateRows.slice(0, GROWTH_EVIDENCE_ROW_LIMIT) as GrowthGateEvidence[],
    publications: publicationRows.slice(0, GROWTH_EVIDENCE_ROW_LIMIT),
    findings: findingRows.slice(0, GROWTH_EVIDENCE_ROW_LIMIT) as GrowthFindingEvidence[],
    truncated: {
      gates: gateRows.length > GROWTH_EVIDENCE_ROW_LIMIT,
      publications: publicationRows.length > GROWTH_EVIDENCE_ROW_LIMIT,
      findings: findingRows.length > GROWTH_EVIDENCE_ROW_LIMIT,
    },
  };
}

export interface StrategyRecommendationInput {
  dedupeKey: string;
  itemId?: string;
  type: string;
  priority: 1 | 2 | 3;
  title: string;
  rationale: string;
  evidenceRefs: string[];
  data: Record<string, unknown>;
}

export interface SaveStrategyRecommendationsInput {
  projectId: string;
  now: Date;
  expiresAt: Date;
  recommendations: readonly StrategyRecommendationInput[];
}

export interface SaveStrategyRecommendationsResult {
  recommendations: Array<typeof strategyRecommendations.$inferSelect>;
  created: number;
  updated: number;
  reused: number;
}

/** Stable v5-shaped PK makes retries/concurrent runs idempotent without a migration. */
export function deterministicRecommendationId(
  workspaceId: string,
  projectId: string,
  dedupeKey: string,
): string {
  const hex = createHash("sha256")
    .update(stableJson([workspaceId, projectId, dedupeKey]))
    .digest("hex");
  const withVersion = `${hex.slice(0, 12)}5${hex.slice(13, 16)}8${hex.slice(17, 32)}`;
  return `${withVersion.slice(0, 8)}-${withVersion.slice(8, 12)}-${withVersion.slice(12, 16)}-${withVersion.slice(16, 20)}-${withVersion.slice(20, 32)}`;
}

function sameRecommendationSnapshot(
  row: typeof strategyRecommendations.$inferSelect,
  recommendation: StrategyRecommendationInput,
  expiresAt: Date,
): boolean {
  return row.itemId === (recommendation.itemId ?? null)
    && row.type === recommendation.type
    && row.priority === recommendation.priority
    && row.title === recommendation.title
    && row.rationale === recommendation.rationale
    && stableJson(row.evidenceRefs) === stableJson(recommendation.evidenceRefs)
    && stableJson(row.data) === stableJson({ ...recommendation.data, dedupeKey: recommendation.dedupeKey })
    && row.expiresAt?.getTime() === expiresAt.getTime();
}

/** Refresh open recommendations only; accepted/dismissed/done remain human decisions. */
export async function saveStrategyRecommendations(
  db: Database,
  actor: Actor,
  input: SaveStrategyRecommendationsInput,
): Promise<SaveStrategyRecommendationsResult> {
  if (!actor.workspaceId) throw new ContentValidationError("Workspace is required");
  if (currentWorkspaceId() !== actor.workspaceId) throw new ContentValidationError("Workspace scope mismatch");
  await assertProjectAccess(db, actor, input.projectId);
  if (!Number.isFinite(input.now.getTime()) || !Number.isFinite(input.expiresAt.getTime())
    || input.expiresAt <= input.now) {
    throw new ContentValidationError("Recommendation expiry must be in the future");
  }
  if (input.recommendations.length > 200) throw new ContentValidationError("Too many recommendations");
  const keys = new Set<string>();
  for (const recommendation of input.recommendations) {
    if (!recommendation.dedupeKey || recommendation.dedupeKey.length > 200
      || !recommendation.type || !recommendation.title.trim() || !recommendation.rationale.trim()
      || ![1, 2, 3].includes(recommendation.priority)
      || recommendation.evidenceRefs.length === 0
      || recommendation.evidenceRefs.some((ref) => typeof ref !== "string" || !ref.trim())) {
      throw new ContentValidationError("Recommendation requires a dedupe key, priority, rationale and evidence");
    }
    if (keys.has(recommendation.dedupeKey)) throw new ContentValidationError("Duplicate recommendation dedupe key");
    keys.add(recommendation.dedupeKey);
  }
  const itemIds = [...new Set(input.recommendations.flatMap((entry) => entry.itemId ? [entry.itemId] : []))];
  if (itemIds.length > 0) {
    const owned = await db.select({ id: contentItems.id }).from(contentItems).where(and(
      eq(contentItems.workspaceId, actor.workspaceId),
      eq(contentItems.projectId, input.projectId),
      inArray(contentItems.id, itemIds),
    ));
    if (owned.length !== itemIds.length) throw new ContentValidationError("Recommendation item belongs to another project");
  }

  const result: SaveStrategyRecommendationsResult = { recommendations: [], created: 0, updated: 0, reused: 0 };
  for (const recommendation of input.recommendations) {
    const id = deterministicRecommendationId(actor.workspaceId, input.projectId, recommendation.dedupeKey);
    const scope = and(
      eq(strategyRecommendations.id, id),
      eq(strategyRecommendations.workspaceId, actor.workspaceId),
      eq(strategyRecommendations.projectId, input.projectId),
    );
    let [row] = await db.select().from(strategyRecommendations).where(scope).limit(1);
    if (!row) {
      const inserted = await db.insert(strategyRecommendations).values({
        id,
        workspaceId: actor.workspaceId,
        projectId: input.projectId,
        itemId: recommendation.itemId ?? null,
        type: recommendation.type,
        priority: recommendation.priority,
        title: recommendation.title,
        rationale: recommendation.rationale,
        evidenceRefs: recommendation.evidenceRefs,
        data: { ...recommendation.data, dedupeKey: recommendation.dedupeKey },
        status: "open",
        expiresAt: input.expiresAt,
      }).onConflictDoNothing({ target: strategyRecommendations.id }).returning();
      const insertedRow = inserted[0];
      row = insertedRow;
      if (!row) [row] = await db.select().from(strategyRecommendations).where(scope).limit(1);
      if (!row) throw new Error("Recommendation upsert returned no row");
      if (insertedRow) result.created += 1;
      else result.reused += 1;
    } else if (row.status !== "open") {
      result.reused += 1;
    } else if (!sameRecommendationSnapshot(row, recommendation, input.expiresAt)) {
      const updated = await db.update(strategyRecommendations).set({
        itemId: recommendation.itemId ?? null,
        type: recommendation.type,
        priority: recommendation.priority,
        title: recommendation.title,
        rationale: recommendation.rationale,
        evidenceRefs: recommendation.evidenceRefs,
        data: { ...recommendation.data, dedupeKey: recommendation.dedupeKey },
        expiresAt: input.expiresAt,
        updatedAt: input.now,
      }).where(and(
        eq(strategyRecommendations.id, id),
        eq(strategyRecommendations.workspaceId, actor.workspaceId),
        eq(strategyRecommendations.projectId, input.projectId),
        eq(strategyRecommendations.status, "open"),
      )).returning();
      row = updated[0] ?? row;
      if (updated[0]) result.updated += 1;
      else result.reused += 1;
    } else {
      result.reused += 1;
    }
    result.recommendations.push(row);
  }
  return result;
}
