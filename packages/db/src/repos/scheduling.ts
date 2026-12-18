import { Cron } from "croner";
import { and, asc, desc, eq, inArray, isNull, lte, or, sql } from "drizzle-orm";
import {
  contentScheduleSnapshotSchema,
  frozenPipelinePlanSchema,
  hasBrowserSerp,
  hasCloudSearchKey,
  hasCloudWordstatKey,
  scheduleKindSchema,
  type EnqueueRunInput,
  type Env,
  type ScheduleKind,
} from "@seo/shared";
import type { Database } from "../client";
import { currentWorkspaceId } from "../client";
import {
  contentItems,
  contentSchedules,
  credits,
  jobs,
  reports,
  runs,
  scheduleOccurrences,
  users,
} from "../schema/index";
import {
  assertProjectAccess,
  ForbiddenError,
  NotFoundError,
  type Actor,
} from "./access";
import { getCreditsState } from "./credits";
import type { EnqueueDeps } from "./runs";

export type ContentScheduleKind = ScheduleKind;
export type ContentScheduleStatus = "active" | "paused" | "disabled";

export class ScheduleValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ScheduleValidationError";
  }
}

export class ScheduleConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ScheduleConflictError";
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TERMINAL_RUN_STATUSES = ["done", "partial", "failed", "cancelled"] as const;
const ACTIVE_OCCURRENCE_STATUSES = ["planned", "enqueued"] as const;
const DEFAULT_CLAIM_LEASE_MS = 15 * 60_000;

function requireUuid(value: string, field: string): void {
  if (!UUID_RE.test(value)) throw new ScheduleValidationError(`${field} must be a UUID`);
}

function workspace(workspaceId: string): string {
  requireUuid(workspaceId, "workspaceId");
  const scoped = currentWorkspaceId();
  if (scoped !== workspaceId) {
    throw new ScheduleValidationError("Schedule operation requires matching workspace scope");
  }
  return workspaceId;
}

function assertActor(actor: Actor): void {
  workspace(actor.workspaceId);
  requireUuid(actor.userId, "actor.userId");
}

function cleanError(error: unknown, maxLength = 4_000): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.slice(0, maxLength);
}

function asDate(value: unknown): Date {
  const date = value instanceof Date ? value : new Date(String(value));
  if (!Number.isFinite(date.getTime())) throw new ScheduleValidationError("Schedule timestamp is invalid");
  return date;
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function validateCronField(field: string, min: number, max: number, label: string): void {
  if (field.length === 0) throw new ScheduleValidationError(`Cron ${label} field is empty`);
  for (const atom of field.split(",")) {
    if (!atom) throw new ScheduleValidationError(`Cron ${label} field has an empty list item`);
    const pieces = atom.split("/");
    if (pieces.length > 2 || (pieces.length === 2 && !/^[1-9]\d*$/.test(pieces[1]!))) {
      throw new ScheduleValidationError(`Unsupported cron ${label} syntax: ${atom}`);
    }
    const base = pieces[0]!;
    if (pieces.length === 2 && base !== "*" && !base.includes("-")) {
      throw new ScheduleValidationError(`Unsupported cron ${label} syntax: ${atom}`);
    }
    if (base === "*") continue;
    const range = base.split("-");
    if (range.length > 2 || range.some((part) => !/^\d+$/.test(part))) {
      throw new ScheduleValidationError(`Unsupported cron ${label} syntax: ${atom}`);
    }
    const from = Number(range[0]);
    const to = range.length === 2 ? Number(range[1]) : from;
    if (from < min || from > max || to < min || to > max || from > to) {
      throw new ScheduleValidationError(`Cron ${label} value is outside ${min}..${max}: ${atom}`);
    }
  }
}

interface ParsedCronPattern {
  minute: Set<number>;
  hour: Set<number>;
  day: Set<number>;
  month: Set<number>;
  dayOfWeek: Set<number>;
  starDOM: boolean;
  starDOW: boolean;
}

function expandCronField(field: string, min: number, max: number): Set<number> {
  const values = new Set<number>();
  for (const atom of field.split(",")) {
    const [base, rawStep] = atom.split("/");
    const step = rawStep ? Number(rawStep) : 1;
    const range = base!.split("-");
    const from = range[0] === "*" ? min : Number(range[0]);
    const to = range.length === 2 ? Number(range[1]) : range[0] === "*" ? max : from;
    for (let value = from; value <= to; value += step) values.add(value);
  }
  return values;
}

function isWildcardDayField(field: string): boolean {
  if (field === "*") return true;
  const [base, step] = field.split("/");
  return base === "*" && step !== undefined && Number(step) === 1;
}

function parseCron(cron: string, timezone: string): { cron: Cron; pattern: ParsedCronPattern } {
  if (typeof cron !== "string" || cron.trim().split(/\s+/).length !== 5) {
    throw new ScheduleValidationError("Cron must contain exactly five fields");
  }
  const normalized = cron.trim().replace(/\s+/g, " ");
  // Numeric standard cron only. Nicknames, seconds, years, Quartz modifiers,
  // aliases and extension syntax are deliberately rejected rather than guessed.
  if (!/^[0-9*,/\-\s]+$/.test(normalized)) {
    throw new ScheduleValidationError("Only numeric five-field cron syntax is supported");
  }
  const fields = normalized.split(" ");
  validateCronField(fields[0]!, 0, 59, "minute");
  validateCronField(fields[1]!, 0, 23, "hour");
  validateCronField(fields[2]!, 1, 31, "day-of-month");
  validateCronField(fields[3]!, 1, 12, "month");
  validateCronField(fields[4]!, 0, 7, "day-of-week");
  if (typeof timezone !== "string" || !/^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*$/.test(timezone)) {
    throw new ScheduleValidationError("Timezone must be an IANA timezone name");
  }

  const pattern: ParsedCronPattern = {
    minute: expandCronField(fields[0]!, 0, 59),
    hour: expandCronField(fields[1]!, 0, 23),
    day: expandCronField(fields[2]!, 1, 31),
    month: expandCronField(fields[3]!, 1, 12),
    dayOfWeek: new Set([...expandCronField(fields[4]!, 0, 7)].map((day) => day % 7)),
    starDOM: isWildcardDayField(fields[2]!),
    starDOW: isWildcardDayField(fields[4]!),
  };

  try {
    // Validation is separate from the timer: no background job is created.
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
  } catch (error) {
    throw new ScheduleValidationError(`Invalid timezone: ${cleanError(error)}`);
  }

  // With both day fields restricted standard cron uses OR, so an impossible
  // day-of-month can still match the day-of-week. Only reject a DOM-only calendar.
  if (!pattern.starDOM && pattern.starDOW) {
    let possible = false;
    for (let year = 2000; year < 2400 && !possible; year += 1) {
      for (const month of pattern.month) {
        for (let day = 1; day <= daysInMonth(year, month); day += 1) {
          if (pattern.day.has(day)) {
            possible = true;
            break;
          }
        }
      }
    }
    if (!possible) throw new ScheduleValidationError("Cron day-of-month and month can never coincide");
  }

  let cronTimer: Cron;
  try {
    cronTimer = new Cron(normalized, {
      mode: "5-part",
      timezone,
      paused: true,
      unref: true,
      domAndDow: false,
    });
  } catch (error) {
    throw new ScheduleValidationError(`Invalid cron: ${cleanError(error)}`);
  }
  return { pattern, cron: cronTimer };
}

const WEEKDAY_INDEX: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

function zonedParts(date: Date, timezone: string): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  weekday: number;
} {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    weekday: "short",
    hourCycle: "h23",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return {
    year: Number(values.year),
    month: Number(values.month),
    day: Number(values.day),
    hour: Number(values.hour),
    minute: Number(values.minute),
    weekday: WEEKDAY_INDEX[values.weekday!] ?? 0,
  };
}

function matchesWallClock(pattern: ParsedCronPattern, date: Date, timezone: string): boolean {
  const parts = zonedParts(date, timezone);
  if (!pattern.minute.has(parts.minute) || !pattern.hour.has(parts.hour) || !pattern.month.has(parts.month)) {
    return false;
  }
  const dom = pattern.day.has(parts.day);
  const dow = pattern.dayOfWeek.has(parts.weekday);
  return pattern.starDOM ? dow : pattern.starDOW ? dom : dom || dow;
}

/** Next strict five-field cron occurrence, expressed as an absolute instant. */
export function nextCronOccurrence(cron: string, timezone: string, after: Date): Date {
  if (!Number.isFinite(after.getTime())) throw new ScheduleValidationError("Cron reference time is invalid");
  const parsed = parseCron(cron, timezone);
  let cursor = new Date(after.getTime());
  // Croner can map a nonexistent DST wall time to the transition instant. Skip
  // such a candidate unless its local fields still match the requested cron.
  for (let attempts = 0; attempts < 10_000; attempts += 1) {
    const candidate = parsed.cron.nextRun(cursor);
    if (!candidate) throw new ScheduleValidationError("Cron has no next occurrence");
    if (candidate.getTime() <= after.getTime()) {
      cursor = new Date(candidate.getTime() + 1_000);
      continue;
    }
    if (matchesWallClock(parsed.pattern, candidate, timezone)) return candidate;
    cursor = new Date(candidate.getTime() + 1_000);
  }
  throw new ScheduleValidationError("Cron has no valid next occurrence");
}

export function scheduleOccurrenceKey(scheduledAt: Date): string {
  return scheduledAt.toISOString();
}

export function scheduleRetryAt(now: Date, failureCount: number): Date {
  if (!Number.isFinite(now.getTime()) || !Number.isFinite(failureCount)) {
    throw new ScheduleValidationError("Invalid schedule retry time");
  }
  const exponent = Math.max(0, Math.min(8, Math.floor(failureCount) - 1));
  return new Date(now.getTime() + Math.min(15 * 60_000, 30_000 * 2 ** exponent));
}

export interface CreateContentScheduleInput {
  projectId: string;
  itemId?: string | null;
  kind: ContentScheduleKind;
  payload: Record<string, unknown>;
  cron: string;
  timezone?: string;
  status?: ContentScheduleStatus;
  now?: Date;
}

export interface UpdateContentScheduleInput {
  itemId?: string | null;
  kind?: ContentScheduleKind;
  payload?: Record<string, unknown>;
  cron?: string;
  timezone?: string;
  status?: ContentScheduleStatus;
  now?: Date;
}

async function validateItem(
  db: Database,
  actor: Actor,
  projectId: string,
  itemId: string | null | undefined,
): Promise<void> {
  if (!itemId) return;
  requireUuid(itemId, "itemId");
  const [item] = await db
    .select({ id: contentItems.id })
    .from(contentItems)
    .where(and(
      eq(contentItems.id, itemId),
      eq(contentItems.workspaceId, actor.workspaceId),
      eq(contentItems.projectId, projectId),
    ))
    .limit(1);
  if (!item) throw new NotFoundError("Content item not found");
}

async function validateScheduleItem(
  db: Database,
  actor: Actor,
  projectId: string,
  kind: ContentScheduleKind,
  itemId: string | null | undefined,
  payload: Record<string, unknown>,
): Promise<string | null> {
  const snapshot = contentScheduleSnapshotSchema.safeParse(payload);
  if (!snapshot.success) {
    throw new ScheduleValidationError("Schedule payload must be a strict frozen { schemaVersion: 1, run } snapshot");
  }
  const run = snapshot.data.run;
  if (run.projectId !== projectId || run.initiatedBy !== actor.userId) {
    throw new ScheduleValidationError("Frozen schedule run projectId/initiatedBy do not match its owner");
  }
  const operational = kind === "monitoring" || kind === "neuro_monitoring" || kind === "digest_weekly";
  let planCandidate: unknown;
  if (run.kind === "pipeline") {
    planCandidate = run.manifest.pipelinePlan;
    if (!run.toolId || run.toolId !== `pipeline:${kind}`) {
      throw new ScheduleValidationError("Frozen pipeline toolId does not match schedule kind");
    }
  } else if (run.kind === "tool") {
    if (operational) {
      throw new ScheduleValidationError("Operational schedules require a frozen pipeline run");
    }
    if (run.units.length !== 1 || run.units[0]?.kind !== "pipeline_orchestrator") {
      throw new ScheduleValidationError("Frozen tool schedule must contain exactly one pipeline_orchestrator unit");
    }
    planCandidate = run.units[0].payload.plan;
    const allowedTools = kind === "content_produce" ? ["content_produce", "content_refresh"] : ["content_release"];
    if (!run.toolId || !allowedTools.includes(run.toolId) || run.units[0].payload.templateId !== kind) {
      throw new ScheduleValidationError("Frozen tool schedule does not match schedule kind");
    }
  } else {
    throw new ScheduleValidationError("Only frozen pipeline/tool schedules can be scheduled");
  }
  const plan = frozenPipelinePlanSchema.safeParse(planCandidate);
  if (!plan.success || plan.data.templateId !== kind || plan.data.context.projectId !== projectId
    || (plan.data.input.projectId !== undefined && plan.data.input.projectId !== projectId)) {
    throw new ScheduleValidationError("Frozen schedule plan does not match its project/kind");
  }
  const payloadItem = plan.data.input.contentId;
  if (payloadItem !== undefined && (typeof payloadItem !== "string" || !UUID_RE.test(payloadItem))) {
    throw new ScheduleValidationError("Frozen schedule input.contentId must be a UUID");
  }
  if (operational) {
    if (itemId || payloadItem !== undefined) {
      throw new ScheduleValidationError("Operational schedules must not target a content item");
    }
    return null;
  }
  if (kind === "content_produce") {
    const sourceVersion = plan.data.input.refreshFromVersionId;
    const reason = plan.data.input.refreshReason;
    if (
      typeof payloadItem !== "string"
      || typeof sourceVersion !== "string"
      || !UUID_RE.test(sourceVersion)
      || typeof reason !== "string"
      || reason.trim().length === 0
      || reason.length > 4_000
    ) {
      throw new ScheduleValidationError("Recurring production requires an existing item and complete refresh lineage");
    }
  }
  if (itemId && payloadItem && itemId !== payloadItem) {
    throw new ScheduleValidationError("Schedule itemId does not match frozen input.contentId");
  }
  const resolvedItemId = itemId ?? payloadItem ?? null;
  if (kind === "content_release" && !resolvedItemId) {
    throw new ScheduleValidationError("A release schedule requires an itemId or frozen input.contentId");
  }
  await validateItem(db, actor, projectId, resolvedItemId);
  // Persist the same identity the worker validates against. Release input has
  // no separate projectId, so contentId and the claimed item must never diverge.
  return resolvedItemId;
}

export async function createContentSchedule(
  db: Database,
  actor: Actor,
  input: CreateContentScheduleInput,
): Promise<typeof contentSchedules.$inferSelect> {
  assertActor(actor);
  requireUuid(input.projectId, "projectId");
  if (!input.payload || typeof input.payload !== "object" || Array.isArray(input.payload)) {
    throw new ScheduleValidationError("Schedule payload must be an object");
  }
  if (!contentScheduleSnapshotSchema.safeParse(input.payload).success) {
    throw new ScheduleValidationError("Schedule payload must be a strict frozen { schemaVersion: 1, run } snapshot");
  }
  if (!scheduleKindSchema.safeParse(input.kind).success) {
    throw new ScheduleValidationError("Unsupported schedule kind");
  }
  const status = input.status ?? "active";
  if (!["active", "paused", "disabled"].includes(status)) {
    throw new ScheduleValidationError("Unsupported schedule status");
  }
  const timezone = input.timezone ?? "UTC";
  const now = input.now ?? new Date();
  const nextRunAt = nextCronOccurrence(input.cron, timezone, now);

  return db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    await assertProjectAccess(tx, actor, input.projectId);
    const itemId = await validateScheduleItem(tx, actor, input.projectId, input.kind, input.itemId, input.payload);
    const [created] = await tx.insert(contentSchedules).values({
      workspaceId: actor.workspaceId,
      projectId: input.projectId,
      itemId,
      kind: input.kind,
      payload: input.payload,
      cron: input.cron.trim().replace(/\s+/g, " "),
      timezone,
      status,
      nextRunAt,
      createdBy: actor.userId,
    }).returning();
    if (!created) throw new Error("Schedule insert returned no row");
    return created;
  });
}

export async function getContentSchedule(
  db: Database,
  actor: Actor,
  scheduleId: string,
  projectId: string,
): Promise<typeof contentSchedules.$inferSelect> {
  assertActor(actor);
  requireUuid(scheduleId, "scheduleId");
  requireUuid(projectId, "projectId");
  const [schedule] = await db.select().from(contentSchedules).where(and(
    eq(contentSchedules.id, scheduleId),
    eq(contentSchedules.workspaceId, actor.workspaceId),
    eq(contentSchedules.projectId, projectId),
  )).limit(1);
  if (!schedule) throw new NotFoundError("Content schedule not found");
  await assertProjectAccess(db, actor, projectId);
  return schedule;
}

export async function listContentSchedules(
  db: Database,
  actor: Actor,
  input: { projectId?: string; includeDisabled?: boolean; kinds?: readonly ContentScheduleKind[]; limit?: number } = {},
): Promise<Array<typeof contentSchedules.$inferSelect>> {
  assertActor(actor);
  if (input.projectId) {
    requireUuid(input.projectId, "projectId");
    await assertProjectAccess(db, actor, input.projectId);
  }
  const conditions = [eq(contentSchedules.workspaceId, actor.workspaceId)];
  if (input.projectId) conditions.push(eq(contentSchedules.projectId, input.projectId));
  if (!input.includeDisabled) conditions.push(inArray(contentSchedules.status, ["active", "paused"]));
  if (input.kinds !== undefined) {
    if (input.kinds.length === 0) return [];
    if (input.kinds.some((kind) => !scheduleKindSchema.safeParse(kind).success)) {
      throw new ScheduleValidationError("Unsupported schedule kind filter");
    }
    conditions.push(inArray(contentSchedules.kind, [...input.kinds]));
  }
  return db.select().from(contentSchedules)
    .where(and(...conditions))
    .orderBy(asc(contentSchedules.nextRunAt), asc(contentSchedules.id))
    .limit(Math.min(Math.max(input.limit ?? 100, 1), 500));
}

/** Пять последних выполнений каждого расписания, включая сбои до создания запуска. */
export async function listScheduleHistory(db: Database, actor: Actor, projectId: string, scheduleIds: string[]) {
  assertActor(actor);
  await assertProjectAccess(db, actor, projectId);
  if (!scheduleIds.length) return [];
  const o = scheduleOccurrences;
  const history = db.select({
    id: o.id, scheduleId: o.scheduleId, scheduledAt: o.scheduledAt, status: o.status, runId: o.runId,
    error: o.error, kind: contentSchedules.kind,
    rank: sql<number>`row_number() over (partition by ${o.scheduleId} order by ${o.scheduledAt} desc, ${o.id} desc)`.as("rank"),
  }).from(o).innerJoin(contentSchedules, eq(contentSchedules.id, o.scheduleId)).where(and(
    eq(contentSchedules.workspaceId, actor.workspaceId), eq(o.workspaceId, actor.workspaceId),
    eq(contentSchedules.projectId, projectId), inArray(o.scheduleId, scheduleIds),
  )).as("history");
  return db.select({
    id: history.id, scheduleId: history.scheduleId, scheduledAt: history.scheduledAt,
    runId: runs.id, status: sql<string>`coalesce(${runs.status}, ${history.status})`, error: history.error,
    errorClass: sql<string | null>`(select ${jobs.errorClass} from ${jobs} where ${jobs.runId} = ${runs.id}
      and ${jobs.status} in ('failed', 'dead') order by ${jobs.updatedAt} desc limit 1)`,
    from: sql<string | null>`coalesce(${runs.manifest}->'reportPeriod'->>'from', ${runs.manifest}->'monitoring'->>'from')`,
    to: sql<string | null>`coalesce(${runs.manifest}->'reportPeriod'->>'to', ${runs.manifest}->'monitoring'->>'to')`,
    reportId: reports.id, format: reports.format, path: reports.path,
  }).from(history)
    .leftJoin(runs, and(eq(runs.id, history.runId), eq(runs.projectId, projectId)))
    .leftJoin(reports, and(eq(reports.runId, runs.id), or(
      and(eq(history.kind, "digest_weekly"), eq(reports.template, "weekly_digest"), eq(reports.format, "docx")),
      and(eq(history.kind, "monitoring"), eq(reports.template, "monitoring"), eq(reports.format, "xlsx")),
      and(eq(history.kind, "neuro_monitoring"), eq(reports.template, "neuro_monitoring_metrics"), eq(reports.format, "csv")),
    )))
    .where(lte(history.rank, 5)).orderBy(asc(history.scheduleId), asc(history.rank));
}

async function lockSchedule(db: Database, actor: Actor, scheduleId: string) {
  requireUuid(scheduleId, "scheduleId");
  const [schedule] = await db.select().from(contentSchedules)
    .where(and(eq(contentSchedules.id, scheduleId), eq(contentSchedules.workspaceId, actor.workspaceId)))
    .limit(1).for("update");
  if (!schedule) throw new NotFoundError("Content schedule not found");
  await assertProjectAccess(db, actor, schedule.projectId);
  return schedule;
}

export async function updateContentSchedule(
  db: Database,
  actor: Actor,
  scheduleId: string,
  input: UpdateContentScheduleInput,
): Promise<typeof contentSchedules.$inferSelect> {
  assertActor(actor);
  return db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    const current = await lockSchedule(tx, actor, scheduleId);
    const projectId = current.projectId;
    const kind = (input.kind ?? current.kind) as ContentScheduleKind;
    const status = input.status ?? current.status;
    if (!scheduleKindSchema.safeParse(kind).success || !["active", "paused", "disabled"].includes(status)) {
      throw new ScheduleValidationError("Unsupported schedule kind or status");
    }
    if (input.payload !== undefined && (!input.payload || typeof input.payload !== "object" || Array.isArray(input.payload))) {
      throw new ScheduleValidationError("Schedule payload must be an object");
    }
    if (input.payload !== undefined && !contentScheduleSnapshotSchema.safeParse(input.payload).success) {
      throw new ScheduleValidationError("Schedule payload must be a strict frozen { schemaVersion: 1, run } snapshot");
    }
    const timezone = input.timezone ?? current.timezone;
    // Parse before normalizing so untyped API input cannot cause a TypeError.
    parseCron(input.cron ?? current.cron, timezone);
    const cron = (input.cron ?? current.cron).trim().replace(/\s+/g, " ");
    const requestedItemId = input.itemId === undefined ? current.itemId : input.itemId;
    const definitionChanged = kind !== current.kind
      || requestedItemId !== current.itemId
      || (input.payload !== undefined && JSON.stringify(input.payload) !== JSON.stringify(current.payload))
      || cron !== current.cron || timezone !== current.timezone;
    const resuming = status === "active" && current.status !== "active";
    // Legacy definitions that no longer meet creation policy must remain
    // disable-able, but may not be edited or resumed into a runnable schedule.
    const itemId = definitionChanged || resuming
      ? await validateScheduleItem(tx, actor, projectId, kind, requestedItemId, input.payload ?? current.payload)
      : requestedItemId;
    const recalculate = input.cron !== undefined || input.timezone !== undefined ||
      (input.status !== undefined && input.status !== current.status) || current.status !== "active";
    const now = input.now ?? new Date();
    const [updated] = await tx.update(contentSchedules).set({
      itemId,
      kind,
      payload: input.payload ?? current.payload,
      cron,
      timezone,
      status,
      nextRunAt: recalculate ? nextCronOccurrence(cron, timezone, now) : current.nextRunAt,
      updatedAt: now,
    }).where(and(eq(contentSchedules.id, scheduleId), eq(contentSchedules.workspaceId, actor.workspaceId))).returning();
    if (!updated) throw new NotFoundError("Content schedule not found");
    if (definitionChanged) {
      await tx.update(scheduleOccurrences).set({ status: "failed", error: "Schedule changed before enqueue" })
        .where(and(
          eq(scheduleOccurrences.scheduleId, scheduleId),
          eq(scheduleOccurrences.workspaceId, actor.workspaceId),
          eq(scheduleOccurrences.status, "planned"),
        ));
    }
    if (status === "disabled") {
      await tx.update(scheduleOccurrences).set({ status: "failed", error: "Schedule disabled" })
        .where(and(
          eq(scheduleOccurrences.scheduleId, scheduleId),
          eq(scheduleOccurrences.workspaceId, actor.workspaceId),
          inArray(scheduleOccurrences.status, ["planned", "enqueued"]),
          isNull(scheduleOccurrences.runId),
        ));
    }
    return updated;
  });
}

export async function disableContentSchedule(db: Database, actor: Actor, scheduleId: string): Promise<boolean> {
  assertActor(actor);
  return db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    await lockSchedule(tx, actor, scheduleId);
    const updated = await tx.update(contentSchedules).set({ status: "disabled", updatedAt: new Date() })
      .where(and(eq(contentSchedules.id, scheduleId), eq(contentSchedules.workspaceId, actor.workspaceId)))
      .returning({ id: contentSchedules.id });
    if (updated.length === 0) return false;
    await tx.update(scheduleOccurrences).set({ status: "failed", error: "Schedule disabled" })
      .where(and(
        eq(scheduleOccurrences.scheduleId, scheduleId),
        eq(scheduleOccurrences.workspaceId, actor.workspaceId),
        inArray(scheduleOccurrences.status, ["planned", "enqueued"]),
        isNull(scheduleOccurrences.runId),
      ));
    return true;
  });
}

export async function deleteContentSchedule(db: Database, actor: Actor, scheduleId: string): Promise<boolean> {
  assertActor(actor);
  return db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    await lockSchedule(tx, actor, scheduleId);
    const deleted = await tx.delete(contentSchedules)
      .where(and(eq(contentSchedules.id, scheduleId), eq(contentSchedules.workspaceId, actor.workspaceId)))
      .returning({ id: contentSchedules.id });
    return deleted.length > 0;
  });
}

const ENQUEUE_ATTEMPT_PREFIX = /^\[schedule-enqueue-attempt=(\d{1,2})\]\s*/;

function scheduleFailureCount(error: string | null | undefined): number {
  const match = ENQUEUE_ATTEMPT_PREFIX.exec(error ?? "");
  return match ? Number(match[1]) : 0;
}

function scheduleFailureMessage(error: unknown, attempt: number): string {
  return `[schedule-enqueue-attempt=${attempt}] ${cleanError(error)}`.slice(0, 4_000);
}

export interface ClaimedScheduleOccurrence {
  occurrenceId: string;
  scheduleId: string;
  workspaceId: string;
  projectId: string;
  itemId: string | null;
  kind: ContentScheduleKind;
  payload: Record<string, unknown>;
  cron: string;
  timezone: string;
  scheduledAt: Date;
  idempotencyKey: string;
  createdBy: string;
  creatorRole: "user" | "admin";
  /** Number of prior failed enqueue attempts, recovered from occurrence.error. */
  failureCount: number;
}

interface DueScheduleRow extends Record<string, unknown> {
  id: string;
  workspaceId: string;
  projectId: string;
  itemId: string | null;
  kind: ContentScheduleKind;
  payload: Record<string, unknown>;
  cron: string;
  timezone: string;
  nextRunAt: Date;
  createdBy: string;
  creatorRole: "user" | "admin";
}

function claimedFrom(schedule: DueScheduleRow, occurrence: {
  id: string;
  scheduledAt: Date;
  idempotencyKey: string;
  error?: string | null;
}): ClaimedScheduleOccurrence {
  return {
    occurrenceId: occurrence.id,
    scheduleId: schedule.id,
    workspaceId: schedule.workspaceId,
    projectId: schedule.projectId,
    itemId: schedule.itemId,
    kind: schedule.kind,
    payload: schedule.payload,
    cron: schedule.cron,
    timezone: schedule.timezone,
    scheduledAt: occurrence.scheduledAt,
    idempotencyKey: occurrence.idempotencyKey,
    createdBy: schedule.createdBy,
    creatorRole: schedule.creatorRole,
    failureCount: scheduleFailureCount(occurrence.error),
  };
}

/**
 * Tenant-scoped durable tick. The schedule row lock serializes claim,
 * occurrence insertion and nextRunAt advancement; SKIP LOCKED lets other
 * tenants/workers proceed. An unresolved occurrence blocks the same schedule.
 */
export async function claimDueScheduleOccurrences(
  db: Database,
  input: { workspaceId: string; now?: Date; limit?: number; claimLeaseMs?: number },
): Promise<ClaimedScheduleOccurrence[]> {
  workspace(input.workspaceId);
  const now = input.now ?? new Date();
  const limit = Math.min(Math.max(input.limit ?? 100, 1), 500);
  const leaseMs = Math.max(30_000, input.claimLeaseMs ?? DEFAULT_CLAIM_LEASE_MS);

  return db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    // Reconcile terminal runs even if their completion callback raced the
    // occurrence's runId write. This makes schedule ticks a recovery loop.
    await tx.execute(sql`
      UPDATE schedule_occurrences o
      SET status = CASE WHEN r.status IN ('done', 'partial') THEN 'done' ELSE 'failed' END,
          error = CASE WHEN r.status IN ('done', 'partial') THEN NULL ELSE left('Run ' || r.status, 4000) END
      FROM runs r
      WHERE o.run_id = r.id
        AND o.workspace_id = ${input.workspaceId}
        AND o.status = 'enqueued'
        AND r.status IN ('done', 'partial', 'failed', 'cancelled')
    `);
    // A crash after claim but before enqueue leaves no runId. Recover only after
    // a conservative lease; normal enqueueRun is DB-only and much shorter.
    await tx.execute(sql`
      UPDATE content_schedules s
      SET next_run_at = ${now}, updated_at = now()
      FROM schedule_occurrences o
      WHERE o.schedule_id = s.id
        AND s.workspace_id = ${input.workspaceId}
        AND o.workspace_id = ${input.workspaceId}
        AND o.status = 'enqueued'
        AND o.run_id IS NULL
        AND s.last_run_at < ${new Date(now.getTime() - leaseMs)}
    `);
    await tx.execute(sql`
      UPDATE schedule_occurrences o
      SET status = 'planned'
      FROM content_schedules s
      WHERE o.schedule_id = s.id
        AND s.workspace_id = ${input.workspaceId}
        AND o.workspace_id = ${input.workspaceId}
        AND o.status = 'enqueued'
        AND o.run_id IS NULL
        AND s.last_run_at < ${new Date(now.getTime() - leaseMs)}
    `);

    const candidates = await tx.execute<DueScheduleRow>(sql`
      SELECT s.id, s.workspace_id AS "workspaceId", s.project_id AS "projectId",
             s.item_id AS "itemId", s.kind, s.payload, s.cron, s.timezone,
             s.next_run_at AS "nextRunAt", s.created_by AS "createdBy",
             u.role AS "creatorRole"
      FROM content_schedules s
      JOIN users u ON u.id = s.created_by AND u.workspace_id = s.workspace_id
      WHERE s.workspace_id = ${input.workspaceId}
        AND s.status = 'active'
        AND s.next_run_at <= ${now}
        AND u.blocked_at IS NULL
      ORDER BY s.next_run_at, s.id
      FOR UPDATE OF s SKIP LOCKED
      LIMIT ${limit}
    `);

    const dueSchedules = candidates.rows.map((schedule) => ({
      ...schedule,
      nextRunAt: asDate(schedule.nextRunAt),
    }));
    const claimed: ClaimedScheduleOccurrence[] = [];
    for (const schedule of dueSchedules) {
      if (schedule.workspaceId !== input.workspaceId) {
        throw new ScheduleValidationError("Schedule claim returned another workspace");
      }
      const [planned] = await tx.select().from(scheduleOccurrences)
        .where(and(
          eq(scheduleOccurrences.scheduleId, schedule.id),
          eq(scheduleOccurrences.workspaceId, input.workspaceId),
          eq(scheduleOccurrences.status, "planned"),
        ))
        .orderBy(asc(scheduleOccurrences.scheduledAt))
        .limit(1).for("update");
      if (planned) {
        const [claimedRow] = await tx.update(scheduleOccurrences).set({ status: "enqueued" })
          .where(and(
            eq(scheduleOccurrences.id, planned.id),
            eq(scheduleOccurrences.workspaceId, input.workspaceId),
            eq(scheduleOccurrences.status, "planned"),
          )).returning({
            id: scheduleOccurrences.id,
            scheduledAt: scheduleOccurrences.scheduledAt,
            idempotencyKey: scheduleOccurrences.idempotencyKey,
          });
        if (claimedRow) {
          await tx.update(contentSchedules).set({ lastRunAt: now, updatedAt: now })
            .where(eq(contentSchedules.id, schedule.id));
          claimed.push(claimedFrom(schedule, { ...claimedRow, error: planned.error }));
        }
        continue;
      }

      const [unresolved] = await tx.select({ id: scheduleOccurrences.id }).from(scheduleOccurrences)
        .where(and(
          eq(scheduleOccurrences.scheduleId, schedule.id),
          eq(scheduleOccurrences.workspaceId, input.workspaceId),
          eq(scheduleOccurrences.status, "enqueued"),
        )).limit(1);
      if (unresolved) continue;

      const scheduledAt = schedule.nextRunAt;
      const key = scheduleOccurrenceKey(scheduledAt);
      const nextRunAt = nextCronOccurrence(
        schedule.cron,
        schedule.timezone,
        new Date(Math.max(scheduledAt.getTime(), now.getTime())),
      );
      const inserted = await tx.insert(scheduleOccurrences).values({
        workspaceId: input.workspaceId,
        scheduleId: schedule.id,
        scheduledAt,
        status: "enqueued",
        idempotencyKey: key,
      }).onConflictDoNothing({ target: [scheduleOccurrences.scheduleId, scheduleOccurrences.idempotencyKey] })
        .returning({ id: scheduleOccurrences.id, scheduledAt: scheduleOccurrences.scheduledAt, idempotencyKey: scheduleOccurrences.idempotencyKey });
      let occurrence: Parameters<typeof claimedFrom>[1] | undefined = inserted[0];
      if (!occurrence) {
        const [existing] = await tx.select().from(scheduleOccurrences)
          .where(and(
            eq(scheduleOccurrences.scheduleId, schedule.id),
            eq(scheduleOccurrences.workspaceId, input.workspaceId),
            eq(scheduleOccurrences.idempotencyKey, key),
          )).limit(1).for("update");
        if (!existing || existing.status !== "planned") continue;
        const updated = await tx.update(scheduleOccurrences).set({ status: "enqueued" })
          .where(and(
            eq(scheduleOccurrences.id, existing.id),
            eq(scheduleOccurrences.workspaceId, input.workspaceId),
            eq(scheduleOccurrences.status, "planned"),
          )).returning({
            id: scheduleOccurrences.id,
            scheduledAt: scheduleOccurrences.scheduledAt,
            idempotencyKey: scheduleOccurrences.idempotencyKey,
          });
        if (updated[0]) occurrence = { ...updated[0], error: existing.error };
        else continue;
      }
      await tx.update(contentSchedules).set({ nextRunAt, lastRunAt: now, updatedAt: now })
        .where(eq(contentSchedules.id, schedule.id));
      if (occurrence) claimed.push(claimedFrom(schedule, occurrence));
    }
    return claimed;
  });
}

export async function markScheduleOccurrenceEnqueued(
  db: Database,
  input: { workspaceId: string; occurrenceId: string; runId: string },
): Promise<boolean> {
  workspace(input.workspaceId);
  requireUuid(input.occurrenceId, "occurrenceId");
  requireUuid(input.runId, "runId");
  return db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    const [occurrence] = await tx.select().from(scheduleOccurrences)
      .where(and(eq(scheduleOccurrences.id, input.occurrenceId), eq(scheduleOccurrences.workspaceId, input.workspaceId)))
      .limit(1).for("update");
    if (!occurrence || !["planned", "enqueued", "failed"].includes(occurrence.status)
      || (occurrence.status === "failed" && occurrence.runId !== null)) return false;
    if (occurrence.runId && occurrence.runId !== input.runId) return false;
    const [run] = await tx.select({ id: runs.id, projectId: runs.projectId, status: runs.status })
      .from(runs)
      .where(and(
        eq(runs.id, input.runId),
        sql`${runs.manifest}->>'scheduleOccurrenceId' = ${input.occurrenceId}`,
        sql`${runs.manifest}->>'scheduleId' = ${occurrence.scheduleId}`,
      )).limit(1);
    const [schedule] = await tx.select({
      projectId: contentSchedules.projectId,
      cron: contentSchedules.cron,
      timezone: contentSchedules.timezone,
      nextRunAt: contentSchedules.nextRunAt,
    }).from(contentSchedules)
      .where(and(
        eq(contentSchedules.id, occurrence.scheduleId),
        eq(contentSchedules.workspaceId, input.workspaceId),
      )).limit(1);
    if (!run || !schedule || run.projectId !== schedule.projectId) return false;
    const now = new Date();
    const terminal = (TERMINAL_RUN_STATUSES as readonly string[]).includes(run.status);
    const status = !terminal ? "enqueued" : run.status === "done" || run.status === "partial" ? "done" : "failed";
    await tx.update(scheduleOccurrences).set({
      status,
      runId: input.runId,
      error: status === "failed" ? `Run ${run.status}` : null,
    }).where(eq(scheduleOccurrences.id, input.occurrenceId));
    if (schedule.nextRunAt.getTime() <= now.getTime()) {
      await tx.update(contentSchedules).set({
        nextRunAt: nextCronOccurrence(
          schedule.cron,
          schedule.timezone,
          new Date(Math.max(occurrence.scheduledAt.getTime(), now.getTime())),
        ),
        updatedAt: now,
      }).where(eq(contentSchedules.id, occurrence.scheduleId));
    }
    return true;
  });
}

export async function retryScheduleOccurrence(
  db: Database,
  input: { workspaceId: string; occurrenceId: string; error: unknown; retryAt?: Date },
): Promise<boolean> {
  workspace(input.workspaceId);
  return db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    const [occurrence] = await tx.select().from(scheduleOccurrences)
      .where(and(eq(scheduleOccurrences.id, input.occurrenceId), eq(scheduleOccurrences.workspaceId, input.workspaceId)))
      .limit(1).for("update");
    if (!occurrence || occurrence.status !== "enqueued" || occurrence.runId) return false;
    const now = new Date();
    const attempt = scheduleFailureCount(occurrence.error) + 1;
    const retryAt = input.retryAt ?? scheduleRetryAt(now, attempt);
    if (!Number.isFinite(retryAt.getTime())) throw new ScheduleValidationError("retryAt is invalid");
    await tx.update(scheduleOccurrences).set({ status: "planned", error: scheduleFailureMessage(input.error, attempt) })
      .where(eq(scheduleOccurrences.id, input.occurrenceId));
    await tx.update(contentSchedules).set({
      nextRunAt: sql`least(${contentSchedules.nextRunAt}, ${retryAt})`,
      lastRunAt: retryAt,
      updatedAt: retryAt,
    }).where(eq(contentSchedules.id, occurrence.scheduleId));
    return true;
  });
}

export async function failScheduleOccurrence(
  db: Database,
  input: { workspaceId: string; occurrenceId: string; error: unknown },
): Promise<boolean> {
  workspace(input.workspaceId);
  const updated = await db.update(scheduleOccurrences).set({ status: "failed", error: cleanError(input.error) })
    .where(and(
      eq(scheduleOccurrences.id, input.occurrenceId),
      eq(scheduleOccurrences.workspaceId, input.workspaceId),
      inArray(scheduleOccurrences.status, ACTIVE_OCCURRENCE_STATUSES),
      isNull(scheduleOccurrences.runId),
    )).returning({ id: scheduleOccurrences.id });
  return updated.length > 0;
}

export async function completeScheduleOccurrenceByRun(
  db: Database,
  input: { workspaceId: string; runId: string; status: "done" | "failed"; error?: unknown },
): Promise<boolean> {
  workspace(input.workspaceId);
  const status = input.status === "done" ? "done" : "failed";
  const updated = await db.update(scheduleOccurrences).set({
    status,
    error: status === "failed" ? cleanError(input.error ?? "Scheduled run failed") : null,
  }).where(and(
    eq(scheduleOccurrences.runId, input.runId),
    eq(scheduleOccurrences.workspaceId, input.workspaceId),
    eq(scheduleOccurrences.status, "enqueued"),
  )).returning({ id: scheduleOccurrences.id });
  return updated.length > 0;
}

export interface ScheduleRunEnqueueService {
  enqueue(input: {
    occurrence: ClaimedScheduleOccurrence;
    run: EnqueueRunInput;
  }): Promise<{ runId: string }>;
}

export type ScheduleRunEnqueueFunction = (
  db: Database,
  actor: Actor,
  input: EnqueueRunInput,
  deps: EnqueueDeps,
) => Promise<{ runId: string }>;

export type ScheduleEnqueueDepsResolver = (
  db: Database,
  actor: Actor,
  occurrence: ClaimedScheduleOccurrence,
) => Promise<EnqueueDeps> | EnqueueDeps;

const DEFAULT_DAILY_CREDIT_LIMIT = 1_000;

/**
 * Worker-side equivalent of the web API's per-user enqueue dependencies.
 * Keep the frozen run payload in the schedule; resolve only current limits and
 * capabilities so authorization and method resolution still use the real
 * enqueueRun path.
 */
export async function scheduleEnqueueDeps(
  db: Database,
  actor: Actor,
  env: Env,
): Promise<EnqueueDeps> {
  const today = await getCreditsState(db, actor.userId);
  let dailyCreditLimit = today?.dailyLimit;
  if (dailyCreditLimit === undefined) {
    const [latest] = await db.select({ dailyLimit: credits.dailyLimit })
      .from(credits)
      .where(eq(credits.userId, actor.userId))
      .orderBy(desc(credits.date))
      .limit(1);
    dailyCreditLimit = latest?.dailyLimit;
  }
  return {
    dailyCreditLimit: dailyCreditLimit ?? DEFAULT_DAILY_CREDIT_LIMIT,
    cloudSearchAvailable: hasCloudSearchKey(env),
    cloudWordstatAvailable: hasCloudWordstatKey(env),
    browserSerpAvailable: hasBrowserSerp(env),
    adminCreditOverride: actor.role === "admin",
    chunkSizeOverride: env.JOB_INSERT_CHUNK_SIZE,
  };
}

/**
 * Adapter around the real enqueueRun API. Schedule/occurrence/user locks and a
 * transaction-scoped advisory lock serialize retries. Run insertion and
 * occurrence binding commit atomically, while enqueueRun retains all normal
 * authorization, credit and method-resolution checks.
 */
export function bindScheduleRunEnqueuer(
  db: Database,
  enqueue: ScheduleRunEnqueueFunction,
  resolveDeps: ScheduleEnqueueDepsResolver,
): ScheduleRunEnqueueService {
  return {
    async enqueue({ occurrence, run }) {
      assertActor({
        userId: occurrence.createdBy,
        workspaceId: occurrence.workspaceId,
        role: occurrence.creatorRole,
      });
      return db.transaction(async (transaction) => {
        const tx = transaction as unknown as Database;
        // Follow the same schedule-before-occurrence lock order as disable/update.
        const [schedule] = await tx.select().from(contentSchedules)
          .where(and(
            eq(contentSchedules.id, occurrence.scheduleId),
            eq(contentSchedules.workspaceId, occurrence.workspaceId),
          ))
          .limit(1)
          .for("update");
        if (!schedule || schedule.status !== "active") {
          throw new ScheduleConflictError("Schedule is no longer active");
        }
        if (schedule.projectId !== occurrence.projectId || schedule.kind !== occurrence.kind
          || schedule.itemId !== occurrence.itemId
          || JSON.stringify(schedule.payload) !== JSON.stringify(occurrence.payload)) {
          throw new ScheduleConflictError("Schedule changed after occurrence claim");
        }

        const [creator] = await tx.select({ id: users.id, role: users.role })
          .from(users)
          .where(and(
            eq(users.id, occurrence.createdBy),
            eq(users.workspaceId, occurrence.workspaceId),
            isNull(users.blockedAt),
          ))
          .limit(1)
          .for("update");
        if (!creator || (creator.role !== "user" && creator.role !== "admin")) {
          throw new ForbiddenError("Schedule creator is blocked or missing");
        }
        const actor: Actor = {
          userId: creator.id,
          workspaceId: occurrence.workspaceId,
          role: creator.role,
        };

        const [lockedOccurrence] = await tx.select().from(scheduleOccurrences)
          .where(and(
            eq(scheduleOccurrences.id, occurrence.occurrenceId),
            eq(scheduleOccurrences.workspaceId, occurrence.workspaceId),
            eq(scheduleOccurrences.scheduleId, occurrence.scheduleId),
          ))
          .limit(1)
          .for("update");
        if (!lockedOccurrence || !["planned", "enqueued", "failed"].includes(lockedOccurrence.status)) {
          throw new ScheduleConflictError("Schedule occurrence is not claimable");
        }
        if (lockedOccurrence.runId && !["planned", "enqueued"].includes(lockedOccurrence.status)) {
          throw new ScheduleConflictError("Schedule occurrence is already terminal");
        }
        // The occurrence row lock is sufficient: every adapter caller takes it
        // before checking or creating a run. The advisory key also protects
        // against older workers that performed the lookup before this lock.
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${occurrence.occurrenceId}, 0))`);

        const [existing] = await tx.select({ id: runs.id }).from(runs).where(and(
          eq(runs.projectId, occurrence.projectId),
          eq(runs.initiatedBy, occurrence.createdBy),
          sql`${runs.manifest}->>'scheduleOccurrenceId' = ${occurrence.occurrenceId}`,
          sql`${runs.manifest}->>'scheduleId' = ${occurrence.scheduleId}`,
        )).orderBy(desc(runs.createdAt)).limit(1);
        if (existing) {
          if (lockedOccurrence.runId && lockedOccurrence.runId !== existing.id) {
            throw new ScheduleConflictError("Schedule occurrence already has another run");
          }
          const bound = await markScheduleOccurrenceEnqueued(tx, {
            workspaceId: occurrence.workspaceId,
            occurrenceId: occurrence.occurrenceId,
            runId: existing.id,
          });
          if (!bound) throw new ScheduleConflictError("Existing scheduled run could not be bound");
          return { runId: existing.id };
        }
        if (lockedOccurrence.runId) {
          throw new ScheduleConflictError("Bound schedule run was not found");
        }

        const deps = await resolveDeps(tx, actor, occurrence);
        const result = await enqueue(tx, actor, {
          ...run,
          projectId: occurrence.projectId,
          initiatedBy: occurrence.createdBy,
          manifest: {
            ...run.manifest,
            scheduleId: occurrence.scheduleId,
            scheduleOccurrenceId: occurrence.occurrenceId,
            scheduleOccurrenceKey: occurrence.idempotencyKey,
            scheduleKind: occurrence.kind,
            scheduledAt: occurrence.scheduledAt.toISOString(),
          },
        }, deps);
        const bound = await markScheduleOccurrenceEnqueued(tx, {
          workspaceId: occurrence.workspaceId,
          occurrenceId: occurrence.occurrenceId,
          runId: result.runId,
        });
        if (!bound) throw new ScheduleConflictError("Scheduled run could not be bound atomically");
        return { runId: result.runId };
      });
    },
  };
}
