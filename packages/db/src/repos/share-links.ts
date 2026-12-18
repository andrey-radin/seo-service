import { createHash, randomBytes } from "node:crypto";
import { and, desc, eq, gt, isNull, or, sql } from "drizzle-orm";
import type { Database } from "../client";
import { shareLinkViews, shareLinks } from "../schema/index";

/**
 * Share-ссылки только для готовых отчётов: в БД хранится sha256 токена,
 * plaintext показывается один раз при создании. Доступ проверяется по
 * активной ссылке (не отозвана, не истекла) и allowDownload.
 */

const SHARE_TOKEN_RE = /^shr_[A-Za-z0-9_-]{43}$/;

export function generateShareToken(): { token: string; tokenHash: string } {
  const token = `shr_${randomBytes(32).toString("base64url")}`;
  return { token, tokenHash: hashShareToken(token) };
}

export function hashShareToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function isShareToken(token: string): boolean {
  return SHARE_TOKEN_RE.test(token);
}

export interface ShareLinkView {
  id: string;
  reportId: string;
  expiresAt: string | null;
  revokedAt: string | null;
  allowDownload: boolean;
  viewCount: number;
  lastViewAt: string | null;
  createdAt: string;
}

export interface ShareLinkRowLike {
  id: string;
  targetId: string;
  expiresAt: Date | null;
  revokedAt: Date | null;
  allowDownload: boolean;
  viewCount: number;
  lastViewAt: Date | null;
  createdAt: Date;
}

export function shareLinkView(row: ShareLinkRowLike): ShareLinkView {
  return {
    id: row.id,
    reportId: row.targetId,
    expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
    revokedAt: row.revokedAt ? row.revokedAt.toISOString() : null,
    allowDownload: row.allowDownload,
    viewCount: row.viewCount,
    lastViewAt: row.lastViewAt ? row.lastViewAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function createReportShareLink(
  db: Database,
  input: {
    workspaceId: string;
    reportId: string;
    createdBy: string;
    expiresAt?: Date | null;
    allowDownload?: boolean;
  },
): Promise<{ token: string; link: ShareLinkView }> {
  const { token, tokenHash } = generateShareToken();
  const [row] = await db
    .insert(shareLinks)
    .values({
      workspaceId: input.workspaceId,
      targetType: "report",
      targetId: input.reportId,
      tokenHash,
      expiresAt: input.expiresAt ?? null,
      allowDownload: input.allowDownload ?? true,
      createdBy: input.createdBy,
    })
    .returning();
  if (!row) throw new Error("Не удалось создать share-ссылку");
  return { token, link: shareLinkView(row) };
}

export async function listReportShareLinks(
  db: Database,
  input: { reportId: string },
): Promise<ShareLinkView[]> {
  const rows = await db
    .select()
    .from(shareLinks)
    .where(and(eq(shareLinks.targetType, "report"), eq(shareLinks.targetId, input.reportId)))
    .orderBy(desc(shareLinks.createdAt))
    .limit(100);
  return rows.map(shareLinkView);
}

export async function revokeReportShareLink(
  db: Database,
  input: { id: string; reportId: string },
): Promise<ShareLinkView | null> {
  const [row] = await db
    .update(shareLinks)
    .set({ revokedAt: new Date() })
    .where(and(
      eq(shareLinks.id, input.id),
      eq(shareLinks.targetType, "report"),
      eq(shareLinks.targetId, input.reportId),
      isNull(shareLinks.revokedAt),
    ))
    .returning();
  return row ? shareLinkView(row) : null;
}

export interface ActiveShareLink {
  id: string;
  workspaceId: string;
  reportId: string;
  allowDownload: boolean;
}

export async function findActiveReportShareLink(
  db: Database,
  input: { tokenHash: string; now?: Date },
): Promise<ActiveShareLink | null> {
  const now = input.now ?? new Date();
  const [row] = await db
    .select({
      id: shareLinks.id,
      workspaceId: shareLinks.workspaceId,
      reportId: shareLinks.targetId,
      allowDownload: shareLinks.allowDownload,
    })
    .from(shareLinks)
    .where(and(
      eq(shareLinks.tokenHash, input.tokenHash),
      eq(shareLinks.targetType, "report"),
      isNull(shareLinks.revokedAt),
      or(isNull(shareLinks.expiresAt), gt(shareLinks.expiresAt, now)),
    ))
    .limit(1);
  return row ?? null;
}

export async function resolveShareLinkWorkspace(
  db: Database,
  tokenHash: string,
): Promise<string | null> {
  const result = await db.execute<{ workspaceId: string | null }>(sql`
    SELECT public.broker_share_workspace(${tokenHash}) AS "workspaceId"
  `);
  return result.rows[0]?.workspaceId ?? null;
}

export async function recordShareLinkView(
  db: Database,
  input: { linkId: string; ip?: string | null; userAgent?: string | null },
): Promise<void> {
  await db.insert(shareLinkViews).values({
    linkId: input.linkId,
    ip: input.ip ?? null,
    ua: input.userAgent ? input.userAgent.slice(0, 500) : null,
  });
  await db
    .update(shareLinks)
    .set({ viewCount: sql`${shareLinks.viewCount} + 1`, lastViewAt: new Date() })
    .where(eq(shareLinks.id, input.linkId));
}
