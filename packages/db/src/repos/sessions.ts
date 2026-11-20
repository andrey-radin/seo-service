import { and, eq, isNull, or } from "drizzle-orm";
import type { Engine } from "@seo/shared";
import { resolveNeuroSession } from "@seo/shared";
import type { Database } from "../client";
import { browserSessions } from "../schema/index";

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
      `Профиль ${profilePath} находится на нешифрованном томе. Требуется BitLocker/LUKS или принятие риска profile_encryption_risk.`,
    );
    this.name = "VolumeEncryptionError";
  }
}

/** Fail-closed при нешифрованном томе; выход — acceptance, а не игнор (§28.32, §28.42). */
export function assertSessionVolumeEncryption(
  session: Pick<BrowserSessionRow, "profilePath" | "volumeEncrypted">,
  hasEncryptionRiskAcceptance: boolean,
): void {
  if (!session.volumeEncrypted && !hasEncryptionRiskAcceptance) {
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
