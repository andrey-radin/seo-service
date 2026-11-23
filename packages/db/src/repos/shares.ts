import { createHash, randomBytes } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import { hashPassword, verifyPassword } from "better-auth/crypto";
import type { Database } from "../client";
import { projects, reports, runs, shareLinks, shareLinkViews, users } from "../schema/index";

/**
 * §5.1 «share_links» / F6 (гостевой доступ по ссылкам):
 * - секрет (URL-токен) показывается один раз, в БД — sha256;
 * - ссылка мягко отозвана: `revokedAt`, строка остаётся;
 * - пароль в `share_links.password_hash` (better-auth/scrypt); секрет токена
 *   и пароль не логируются;
 * - поддерживаемый контент: `report`. Для `snapshot`/`neuro_report`
 *   (таблиц нет) — честная ошибка `UnsupportedShareTargetError`.
 */

export type ShareTargetType = "report";
export const SUPPORTED_SHARE_TARGETS: readonly ShareTargetType[] = ["report"];

export class UnsupportedShareTargetError extends Error {
  constructor(targetType: string) {
    super(`Share target type "${targetType}" is not implemented yet`);
    this.name = "UnsupportedShareTargetError";
    this.targetType = targetType;
  }
  targetType: string;
}

export interface ShareLinkPublic {
  id: string;
  targetType: string;
  targetId: string;
  allowDownload: boolean;
  createdByEmail: string | null;
  createdAt: Date;
  expiresAt: Date | null;
  revokedAt: Date | null;
  viewCount: number;
  lastViewAt: Date | null;
}

export interface CreatedShareLink {
  /** Показывается пользователю один раз: `/share/<token>`. */
  token: string;
  /** То же, без `?` для копирования. */
  link: string;
  key: ShareLinkPublic;
}

export interface ShareReportTarget {
  template: string;
  format: string;
  path: string | null;
  createdAt: Date;
}

export interface PublicShare {
  key: ShareLinkPublic;
  target: ShareReportTarget | null;
  requiresPassword: boolean;
}

export interface SharePublicView {
  key: ShareLinkPublic;
  target: ShareReportTarget | null;
  /** Верный пароль; `false` для неверного. По ссылке без пароля — `null`. */
  passwordOk: boolean | null;
}

const DEFAULT_SHARE_TTL_MS = 7 * 24 * 60 * 60_000;

function hashShareToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function generateShareToken(): string {
  return randomBytes(24).toString("base64url");
}

/** Запись без чувствительных полей: email для UI, но не tokenHash/passwordHash. */
interface ShareLinkViewData {
  id: string;
  targetType: string;
  targetId: string;
  allowDownload: boolean;
  createdAt: Date;
  expiresAt: Date | null;
  revokedAt: Date | null;
  viewCount: number;
  lastViewAt: Date | null;
  email?: string | null;
}

function publicKey(row: ShareLinkViewData): ShareLinkPublic {
  return {
    id: row.id,
    targetType: row.targetType,
    targetId: row.targetId,
    allowDownload: row.allowDownload,
    createdByEmail: row.email ?? null,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    revokedAt: row.revokedAt,
    viewCount: row.viewCount,
    lastViewAt: row.lastViewAt,
  };
}

export interface CreateShareLinkInput {
  workspaceId: string;
  createdBy: string;
  targetType: string;
  targetId: string;
  password?: string | null;
  ttlMs?: number;
  allowDownload?: boolean;
}

/** Контент `report` должен быть в данном workspace. */
export async function findShareTargetReport(
  db: Database,
  workspaceId: string,
  targetId: string,
): Promise<ShareReportTarget | null> {
  const rows = await db
    .select({
      template: reports.template,
      format: reports.format,
      path: reports.path,
      createdAt: reports.createdAt,
    })
    .from(reports)
    .innerJoin(runs, eq(runs.id, reports.runId))
    .innerJoin(projects, eq(projects.id, runs.projectId))
    .where(and(eq(reports.id, targetId), eq(projects.workspaceId, workspaceId)))
    .limit(1);
  return rows[0] ?? null;
}

/** Target по существующей ссылке: без workspace-проверки через `shareLinks.target_id`. */
async function getShareTargetByLinkId(
  db: Database,
  linkId: string,
): Promise<ShareReportTarget | null> {
  const rows = await db
    .select({
      template: reports.template,
      format: reports.format,
      path: reports.path,
      createdAt: reports.createdAt,
    })
    .from(shareLinks)
    .innerJoin(reports, eq(reports.id, shareLinks.targetId))
    .innerJoin(runs, eq(runs.id, reports.runId))
    .innerJoin(projects, eq(projects.id, runs.projectId))
    .where(and(eq(shareLinks.id, linkId), eq(projects.workspaceId, shareLinks.workspaceId)))
    .limit(1);
  return rows[0] ?? null;
}

export async function createShareLink(
  db: Database,
  input: CreateShareLinkInput,
): Promise<CreatedShareLink> {
  if (!SUPPORTED_SHARE_TARGETS.includes(input.targetType as ShareTargetType)) {
    throw new UnsupportedShareTargetError(input.targetType);
  }

  const target = await findShareTargetReport(db, input.workspaceId, input.targetId);
  if (!target) {
    // Честный ответ: контента в данном workspace нет.
    return {
      token: "",
      link: "",
      key: {
        id: "",
        targetType: input.targetType,
        targetId: input.targetId,
        allowDownload: false,
        createdByEmail: null,
        createdAt: new Date(),
        expiresAt: null,
        revokedAt: null,
        viewCount: 0,
        lastViewAt: null,
      },
    };
  }

  const token = generateShareToken();
  const passwordHash = input.password?.trim()
    ? await hashPassword(input.password.trim())
    : null;

  const rows = await db
    .insert(shareLinks)
    .values({
      workspaceId: input.workspaceId,
      targetType: input.targetType,
      targetId: input.targetId,
      tokenHash: hashShareToken(token),
      passwordHash,
      expiresAt: new Date(Date.now() + (input.ttlMs ?? DEFAULT_SHARE_TTL_MS)),
      allowDownload: input.allowDownload ?? false,
      createdBy: input.createdBy,
    })
    .returning({
      id: shareLinks.id,
      targetType: shareLinks.targetType,
      targetId: shareLinks.targetId,
      allowDownload: shareLinks.allowDownload,
      createdAt: shareLinks.createdAt,
      expiresAt: shareLinks.expiresAt,
      revokedAt: shareLinks.revokedAt,
      viewCount: shareLinks.viewCount,
      lastViewAt: shareLinks.lastViewAt,
    });

  const link = rows[0];
  if (!link) throw new Error("Share link insert returned no row");
  return { token, link: `/share/${token}`, key: publicKey(link) };
}

export async function listShareLinks(
  db: Database,
  filter: { workspaceId: string; userId: string; role: "user" | "admin" },
): Promise<ShareLinkPublic[]> {
  const conditions = [eq(shareLinks.workspaceId, filter.workspaceId)];
  if (filter.role === "user") conditions.push(eq(shareLinks.createdBy, filter.userId));

  const rows = await db
    .select({
      id: shareLinks.id,
      targetType: shareLinks.targetType,
      targetId: shareLinks.targetId,
      allowDownload: shareLinks.allowDownload,
      createdAt: shareLinks.createdAt,
      expiresAt: shareLinks.expiresAt,
      revokedAt: shareLinks.revokedAt,
      viewCount: shareLinks.viewCount,
      lastViewAt: shareLinks.lastViewAt,
      email: users.email,
    })
    .from(shareLinks)
    .leftJoin(users, eq(users.id, shareLinks.createdBy))
    .where(and(...conditions))
    .orderBy(sql`${shareLinks.createdAt} DESC`, shareLinks.id);
  return rows.map(publicKey);
}

export interface RevokeShareLinkFilter {
  workspaceId: string;
  id: string;
  userId?: string;
}

export async function revokeShareLink(
  db: Database,
  filter: RevokeShareLinkFilter,
): Promise<ShareLinkPublic | null> {
  const conditions = [
    eq(shareLinks.id, filter.id),
    eq(shareLinks.workspaceId, filter.workspaceId),
    isNull(shareLinks.revokedAt),
  ];
  if (filter.userId) conditions.push(eq(shareLinks.createdBy, filter.userId));

  const rows = await db
    .update(shareLinks)
    .set({ revokedAt: new Date() })
    .where(and(...conditions))
    .returning({
      id: shareLinks.id,
      targetType: shareLinks.targetType,
      targetId: shareLinks.targetId,
      allowDownload: shareLinks.allowDownload,
      createdAt: shareLinks.createdAt,
      expiresAt: shareLinks.expiresAt,
      revokedAt: shareLinks.revokedAt,
      viewCount: shareLinks.viewCount,
      lastViewAt: shareLinks.lastViewAt,
      email: users.email,
    });
  return rows[0] ? publicKey(rows[0]) : null;
}

export async function getSharePublic(
  db: Database,
  token: string,
): Promise<PublicShare | null> {
  if (!token) return null;

  const rows = await db
    .select({
      id: shareLinks.id,
      targetType: shareLinks.targetType,
      targetId: shareLinks.targetId,
      allowDownload: shareLinks.allowDownload,
      createdAt: shareLinks.createdAt,
      expiresAt: shareLinks.expiresAt,
      revokedAt: shareLinks.revokedAt,
      viewCount: shareLinks.viewCount,
      lastViewAt: shareLinks.lastViewAt,
      passwordHash: shareLinks.passwordHash,
      email: users.email,
    })
    .from(shareLinks)
    .leftJoin(users, eq(users.id, shareLinks.createdBy))
    .where(eq(shareLinks.tokenHash, hashShareToken(token)))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  if (row.revokedAt) return null;
  if (row.expiresAt && row.expiresAt.getTime() <= Date.now()) return null;

  const key: ShareLinkPublic = {
    id: row.id,
    targetType: row.targetType,
    targetId: row.targetId,
    allowDownload: row.allowDownload,
    createdByEmail: row.email,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    revokedAt: row.revokedAt,
    viewCount: row.viewCount,
    lastViewAt: row.lastViewAt,
  };
  const target = await getShareTargetByLinkId(db, row.id);
  return { key, target, requiresPassword: Boolean(row.passwordHash) };
}

export async function checkSharePassword(
  db: Database,
  token: string,
  password: string | null,
  ip: string | null = null,
  userAgent: string | null = null,
): Promise<SharePublicView | null> {
  const published = await getSharePublic(db, token);
  if (!published) return null;

  const rows = await db
    .select({ passwordHash: shareLinks.passwordHash })
    .from(shareLinks)
    .where(eq(shareLinks.id, published.key.id))
    .limit(1);
  const hash = rows[0]?.passwordHash;

  if (!hash) {
    // Ссылка без пароля: первый GET-content засчитывает просмотр.
    if (published.target) {
      await recordShareView(db, published.key.id, ip, userAgent);
    }
    return { key: published.key, target: published.target, passwordOk: null };
  }

  const ok =
    password !== null ? await verifyPassword({ hash, password: password.trim() }) : false;
  if (!ok) {
    return { key: published.key, target: null, passwordOk: false };
  }

  const withTarget = await getSharePublic(db, token);
  if (!withTarget) return null;
  const target = await getShareTargetByLinkId(db, withTarget.key.id);
  if (target) {
    await recordShareView(db, withTarget.key.id, ip, userAgent);
  }
  return { key: withTarget.key, target, passwordOk: true };
}

export async function recordShareView(
  db: Database,
  linkId: string,
  ip: string | null,
  userAgent: string | null,
): Promise<void> {
  const now = new Date();
  await db.insert(shareLinkViews).values({ linkId, ip, ua: userAgent, viewedAt: now });
  await db
    .update(shareLinks)
    .set({ viewCount: sql`${shareLinks.viewCount} + 1`, lastViewAt: now })
    .where(eq(shareLinks.id, linkId));
}
