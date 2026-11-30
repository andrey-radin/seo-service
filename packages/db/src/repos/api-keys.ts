import { createHash, randomBytes } from "node:crypto";
import { and, desc, eq, isNull, lt, or, sql } from "drizzle-orm";
import type { Database } from "../client";
import { apiKeys, users } from "../schema/index";

/**
 * §5.1/§8/§26 (F6): ключи REST API v1.
 *
 * - секрет живёт только в ответе на создание, в БД — sha256;
 * - ключ принадлежит пользователю и workspace: блокировка пользователя
 *   инвалидирует и сессии, и ключи;
 * - `disabled` проверяется при каждом запросе, отзыв не требует удаления строки
 *   (аудит и история остаются);
 * - неизвестные scopes отбрасываются, пустой набор прав ключ не получает.
 */

export const API_KEY_SCOPES = ["read"] as const;
export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];

export const DEFAULT_API_KEY_RATE_LIMIT = 60;
export const MIN_API_KEY_RATE_LIMIT = 1;
export const MAX_API_KEY_RATE_LIMIT = 600;

/** `seo_<8 hex>_<32 base64url>`: префикс узнаваем в списке, секрет — хвост. */
const API_KEY_TOKEN_RE = /^seo_[0-9a-f]{8}_[A-Za-z0-9_-]{32}$/;

export interface GeneratedApiKey {
  /** Показывается пользователю один раз. */
  token: string;
  hashed: string;
  /** Безопасный для списка идентификатор: `seo_ab12cd34`. */
  prefix: string;
}

export function hashApiKey(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function isApiKeyToken(token: string): boolean {
  return API_KEY_TOKEN_RE.test(token);
}

export function generateApiKey(): GeneratedApiKey {
  const id = randomBytes(4).toString("hex");
  const secret = randomBytes(24).toString("base64url");
  const token = `seo_${id}_${secret}`;
  return { token, hashed: hashApiKey(token), prefix: `seo_${id}` };
}

/** Оставляет только известные scopes, без дублей и в стабильном порядке. */
export function normalizeApiKeyScopes(
  scopes: readonly string[] | null | undefined,
): ApiKeyScope[] {
  if (!scopes) return [...API_KEY_SCOPES];
  const wanted = new Set(scopes);
  return API_KEY_SCOPES.filter((scope) => wanted.has(scope));
}

export function apiKeyHasScope(
  scopes: readonly string[],
  scope: ApiKeyScope,
): boolean {
  return scopes.includes(scope);
}

export interface ApiKeyPublic {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  disabled: boolean;
  rateLimit: number;
  lastUsedAt: Date | null;
  createdAt: Date;
  userId: string | null;
  ownerEmail: string | null;
  ownerName: string | null;
}

export interface CreateApiKeyInput {
  workspaceId: string;
  userId: string;
  name: string;
  scopes?: readonly string[];
  rateLimit?: number;
}

export interface CreateApiKeyResult {
  /** Plaintext-секрет: вернуть один раз, в БД не сохраняется. */
  token: string;
  key: ApiKeyPublic;
}

export async function createApiKey(
  db: Database,
  input: CreateApiKeyInput,
): Promise<CreateApiKeyResult> {
  const scopes = normalizeApiKeyScopes(input.scopes ?? API_KEY_SCOPES);
  if (scopes.length === 0) {
    throw new Error("API key needs at least one scope");
  }

  const generated = generateApiKey();
  const rows = await db
    .insert(apiKeys)
    .values({
      workspaceId: input.workspaceId,
      userId: input.userId,
      name: input.name,
      prefix: generated.prefix,
      hashed: generated.hashed,
      scopes,
      rateLimit: input.rateLimit ?? DEFAULT_API_KEY_RATE_LIMIT,
    })
    .returning({
      id: apiKeys.id,
      name: apiKeys.name,
      prefix: apiKeys.prefix,
      scopes: apiKeys.scopes,
      disabled: apiKeys.disabled,
      rateLimit: apiKeys.rateLimit,
      lastUsedAt: apiKeys.lastUsedAt,
      createdAt: apiKeys.createdAt,
      userId: apiKeys.userId,
    });

  const row = rows[0];
  if (!row) throw new Error("API key insert returned no row");

  return {
    token: generated.token,
    key: { ...row, ownerEmail: null, ownerName: null },
  };
}

export interface ListApiKeysFilter {
  workspaceId: string;
  /** Если задан — только ключи этого пользователя (не-админ видит свои). */
  userId?: string;
}

export async function listApiKeys(
  db: Database,
  filter: ListApiKeysFilter,
): Promise<ApiKeyPublic[]> {
  const conditions = [eq(apiKeys.workspaceId, filter.workspaceId)];
  if (filter.userId) conditions.push(eq(apiKeys.userId, filter.userId));

  return db
    .select({
      id: apiKeys.id,
      name: apiKeys.name,
      prefix: apiKeys.prefix,
      scopes: apiKeys.scopes,
      disabled: apiKeys.disabled,
      rateLimit: apiKeys.rateLimit,
      lastUsedAt: apiKeys.lastUsedAt,
      createdAt: apiKeys.createdAt,
      userId: apiKeys.userId,
      ownerEmail: users.email,
      ownerName: users.name,
    })
    .from(apiKeys)
    .leftJoin(users, eq(users.id, apiKeys.userId))
    .where(and(...conditions))
    .orderBy(desc(apiKeys.createdAt));
}

export interface RevokeApiKeyFilter {
  workspaceId: string;
  id: string;
  /** Если задан — отозвать можно только свой ключ. */
  userId?: string;
}

/** Мягкий отзыв: строка остаётся для аудита, ключ перестаёт работать. */
export async function revokeApiKey(
  db: Database,
  filter: RevokeApiKeyFilter,
): Promise<ApiKeyPublic | null> {
  const conditions = [
    eq(apiKeys.id, filter.id),
    eq(apiKeys.workspaceId, filter.workspaceId),
    eq(apiKeys.disabled, false),
  ];
  if (filter.userId) conditions.push(eq(apiKeys.userId, filter.userId));

  const rows = await db
    .update(apiKeys)
    .set({ disabled: true })
    .where(and(...conditions))
    .returning({
      id: apiKeys.id,
      name: apiKeys.name,
      prefix: apiKeys.prefix,
      scopes: apiKeys.scopes,
      disabled: apiKeys.disabled,
      rateLimit: apiKeys.rateLimit,
      lastUsedAt: apiKeys.lastUsedAt,
      createdAt: apiKeys.createdAt,
      userId: apiKeys.userId,
    });

  const row = rows[0];
  return row ? { ...row, ownerEmail: null, ownerName: null } : null;
}

/** Narrow 0108 SECURITY DEFINER lookup used before the tenant scope exists. */
export async function resolveApiKeyWorkspace(db: Database, token: string): Promise<string | null> {
  if (!isApiKeyToken(token)) return null;
  const result = await db.execute<{ workspaceId: string | null }>(sql`
    SELECT public.broker_api_key_workspace(${hashApiKey(token)}) AS "workspaceId"
  `);
  return result.rows[0]?.workspaceId ?? null;
}

export interface ApiKeyActor {
  keyId: string;
  keyName: string;
  prefix: string;
  workspaceId: string;
  userId: string;
  role: "user" | "admin";
  scopes: string[];
  rateLimit: number;
}

/**
 * Проверка Bearer-секрета. Возвращает `null` для любого невалидного состояния:
 * нет строки, ключ отозван, владелец заблокирован/удалён, workspace не совпал.
 */
export async function resolveApiKeyActor(
  db: Database,
  token: string,
): Promise<ApiKeyActor | null> {
  if (!isApiKeyToken(token)) return null;

  const rows = await db
    .select({
      keyId: apiKeys.id,
      keyName: apiKeys.name,
      prefix: apiKeys.prefix,
      workspaceId: apiKeys.workspaceId,
      scopes: apiKeys.scopes,
      rateLimit: apiKeys.rateLimit,
      disabled: apiKeys.disabled,
      userId: apiKeys.userId,
      userWorkspaceId: users.workspaceId,
      userRole: users.role,
      userBlockedAt: users.blockedAt,
    })
    .from(apiKeys)
    .innerJoin(users, eq(users.id, apiKeys.userId))
    .where(eq(apiKeys.hashed, hashApiKey(token)))
    .limit(1);

  const row = rows[0];
  if (!row) return null;
  if (row.disabled) return null;
  if (row.userId === null) return null;
  if (row.userBlockedAt !== null) return null;
  if (row.workspaceId !== row.userWorkspaceId) return null;

  return {
    keyId: row.keyId,
    keyName: row.keyName,
    prefix: row.prefix,
    workspaceId: row.workspaceId,
    userId: row.userId,
    role: row.userRole === "admin" ? "admin" : "user",
    scopes: row.scopes,
    rateLimit: row.rateLimit,
  };
}

/** `last_used_at` не пишем на каждый запрос: раз в минуту достаточно. */
export async function touchApiKeyLastUsed(
  db: Database,
  keyId: string,
  now: Date = new Date(),
): Promise<void> {
  const threshold = new Date(now.getTime() - 60_000);
  await db
    .update(apiKeys)
    .set({ lastUsedAt: now })
    .where(
      and(
        eq(apiKeys.id, keyId),
        or(isNull(apiKeys.lastUsedAt), lt(apiKeys.lastUsedAt, threshold)),
      ),
    );
}

/** §8/§25: блокировка пользователя инвалидирует его ключи вместе с сессиями. */
export async function disableApiKeysForUser(
  db: Database,
  userId: string,
): Promise<number> {
  const rows = await db
    .update(apiKeys)
    .set({ disabled: true })
    .where(and(eq(apiKeys.userId, userId), eq(apiKeys.disabled, false)))
    .returning({ id: apiKeys.id });
  return rows.length;
}
