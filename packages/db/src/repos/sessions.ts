import { and, eq, isNull, or } from "drizzle-orm";
import type { Engine } from "@seo/shared";
import {
  BROWSER_SESSION_PURPOSES,
  resolveNeuroSession,
} from "@seo/shared";
import type { Database } from "../client";
import { browserSessions } from "../schema/index";

/** Допустимые цели браузерных сессий (из @seo/shared). */
const VALID_PURPOSES: readonly string[] = BROWSER_SESSION_PURPOSES;

/** Ошибка невалидных аргументов createSession. */
export class SessionValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SessionValidationError";
  }
}

/** Ошибка превышения лимита сессий (BROWSER_SESSIONS_MAX). */
export class SessionLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SessionLimitError";
  }
}

/** Ошибка конфликта уникальности (purpose+engine+projectId). */
export class SessionConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SessionConflictError";
  }
}

export interface CreateBrowserSessionInput {
  purpose: string;
  engine?: string | null;
  projectId?: string | null;
  profilePath: string;
  volumeEncrypted: boolean;
  maxSessions: number;
}

/**
 * Браузерные сессии (§13.2): резолв без fallback project→workspace,
 * создание — только через Admin UI, статус не переписывается автоматически.
 */

export type BrowserSessionRow = typeof browserSessions.$inferSelect;

export interface ResolvedSession {
  session: BrowserSessionRow;
  scope: "project" | "workspace";
}

export async function findNeuroSession(
  db: Database,
  projectId: string | null,
  engine: Engine,
): Promise<ResolvedSession | { missing: true }> {
  const scopeFilter = projectId
    ? or(eq(browserSessions.projectId, projectId), isNull(browserSessions.projectId))
    : isNull(browserSessions.projectId);

  const rows = await db
    .select()
    .from(browserSessions)
    .where(and(eq(browserSessions.purpose, "neuro"), eq(browserSessions.engine, engine), scopeFilter));

  const resolution = resolveNeuroSession({
    projectId,
    engine,
    sessions: rows.map((row) => ({
      id: row.id,
      purpose: row.purpose as "neuro",
      engine: row.engine as Engine | null,
      projectId: row.projectId,
      status: row.status as "active" | "expired" | "captcha" | "login_required" | "unknown",
    })),
  });

  if (resolution.status === "missing") {
    return { missing: true };
  }
  const session = rows.find((row) => row.id === resolution.sessionId);
  if (!session) {
    return { missing: true };
  }
  return { session, scope: resolution.scope };
}

export class VolumeEncryptionError extends Error {
  constructor(public readonly profilePath: string) {
    super(
      `Профиль ${profilePath} находится на нешифрованном томе. Требуется BitLocker/LUKS; браузерная сессия заблокирована.`,
    );
    this.name = "VolumeEncryptionError";
  }
}

/** Fail-closed на нешифрованном томе; обход запрещён. */
export function assertSessionVolumeEncryption(
  session: Pick<BrowserSessionRow, "profilePath" | "volumeEncrypted">,
): void {
  if (!session.volumeEncrypted) {
    throw new VolumeEncryptionError(session.profilePath);
  }
}

export async function markSessionStatus(
  db: Database,
  sessionId: string,
  status: BrowserSessionRow["status"],
  lastError?: string,
): Promise<void> {
  await db
    .update(browserSessions)
    .set({
      status,
      lastError: lastError ?? null,
      lastSuccessAt: status === "active" ? new Date() : undefined,
    })
    .where(eq(browserSessions.id, sessionId));
}

export async function listSessions(db: Database): Promise<BrowserSessionRow[]> {
  return db.select().from(browserSessions).orderBy(browserSessions.createdAt);
}

/**
 * Нейро-сессии для `neuro_session_health` (§13.2): проект + его workspace-сессии.
 * `projectId=null` — только workspace.
 */
export async function listNeuroSessions(
  db: Database,
  projectId: string | null,
): Promise<BrowserSessionRow[]> {
  const scopeFilter = projectId
    ? or(eq(browserSessions.projectId, projectId), isNull(browserSessions.projectId))
    : isNull(browserSessions.projectId);
  return db
    .select()
    .from(browserSessions)
    .where(and(eq(browserSessions.purpose, "neuro"), scopeFilter))
    .orderBy(browserSessions.engine);
}

/**
 * Создание браузерной сессии из Admin UI (§13.2, §25).
 *
 * Правила совпадают с DB-check: `purpose='neuro'` требует `engine`,
 * `wordstat`/`serp`/`render` — запрещают его. Уникальность
 * (purpose, engine, projectId) проверяется до вставки, лимит общего числа
 * сессий — `BROWSER_SESSIONS_MAX` из env. Статус новой сессии — `unknown`:
 * активным его делает только живой прогон, а не админская галочка.
 */
export async function createSession(
  db: Database,
  input: CreateBrowserSessionInput,
): Promise<BrowserSessionRow> {
  const purpose = input.purpose;
  if (!VALID_PURPOSES.includes(purpose)) {
    throw new SessionValidationError(`Недопустимый purpose: ${String(purpose)}`);
  }

  const engine =
    typeof input.engine === "string" && input.engine.trim() !== "" ? input.engine.trim() : null;

  if (purpose === "neuro" && engine === null) {
    throw new SessionValidationError("Для purpose='neuro' обязателен движок (engine)");
  }
  if (purpose !== "neuro" && engine !== null) {
    throw new SessionValidationError(`Для purpose='${purpose}' движок не задаётся`);
  }

  const profilePath = input.profilePath.trim();
  if (profilePath === "") {
    throw new SessionValidationError("Необходимо указать путь к профилю браузера");
  }

  const maxSessions = Math.max(0, Math.floor(input.maxSessions));
  const existing = await db
    .select({ id: browserSessions.id })
    .from(browserSessions)
    .limit(maxSessions + 1);
  if (existing.length >= maxSessions) {
    throw new SessionLimitError(
      `Достигнут лимит браузерных сессий (${maxSessions}). Удалите или отключите неиспользуемые.`,
    );
  }

  const projectId = input.projectId ?? null;
  const conflictFilter = and(
    eq(browserSessions.purpose, purpose),
    engine === null ? isNull(browserSessions.engine) : eq(browserSessions.engine, engine),
    projectId === null ? isNull(browserSessions.projectId) : eq(browserSessions.projectId, projectId),
  );
  const [conflict] = await db
    .select({ id: browserSessions.id })
    .from(browserSessions)
    .where(conflictFilter)
    .limit(1);
  if (conflict) {
    throw new SessionConflictError(
      "Сессия с такой целью, движком и проектом уже существует",
    );
  }

  const [row] = await db
    .insert(browserSessions)
    .values({
      purpose: purpose as BrowserSessionRow["purpose"],
      engine,
      projectId,
      profilePath,
      status: "unknown",
      volumeEncrypted: input.volumeEncrypted,
      createdAt: new Date(),
    })
    .returning();
  if (!row) {
    throw new Error("Не удалось создать браузерную сессию");
  }
  return row;
}
