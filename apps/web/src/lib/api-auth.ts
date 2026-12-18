import { NextResponse } from "next/server";
import {
  apiKeyHasScope,
  consumeDbRateLimit,
  hashedRateLimitKey,
  resolveApiKeyActor,
  resolveApiKeyWorkspace,
  touchApiKeyLastUsed,
  type ApiKeyActor,
  type DbRateLimitDecision,
} from "@seo/db";
import { getDb, withSystem, withWorkspace } from "./db";
import { parseBearerToken } from "./api-token";

/**
 * §26 (F6): аутентификация REST API v1 по `Authorization: Bearer <key>`.
 *
 * Порядок проверок: формат заголовка → hash в БД → disabled/блокировка
 * владельца → scope → лимит. Ответы не раскрывают, существует ли ключ:
 * на любой невалидный ключ — одинаковый 401.
 */

export interface ApiAuthSuccess {
  ok: true;
  actor: ApiKeyActor;
  headers: Record<string, string>;
}

export interface ApiAuthFailure {
  ok: false;
  response: NextResponse;
}

export type ApiAuthResult = ApiAuthSuccess | ApiAuthFailure;

const BEARER_REALM = 'Bearer realm="seo-service"';

export function apiErrorResponse(
  code: string,
  status: number,
  message: string,
  headers: Record<string, string> = {},
): NextResponse {
  return NextResponse.json(
    { error: code, message },
    {
      status,
      headers: status === 401 ? { ...headers, "WWW-Authenticate": BEARER_REALM } : headers,
    },
  );
}

export function rateLimitHeaders(decision: DbRateLimitDecision): Record<string, string> {
  return {
    "X-RateLimit-Limit": String(decision.limit),
    "X-RateLimit-Remaining": String(decision.remaining),
    "X-RateLimit-Reset": String(Math.ceil(decision.resetAt / 1000)),
  };
}

export async function authenticateApiRequest(
  request: Request,
): Promise<ApiAuthResult> {
  const token = parseBearerToken(request.headers.get("authorization"));
  if (!token) {
    return {
      ok: false,
      response: apiErrorResponse(
        "unauthorized",
        401,
        "Передайте ключ в заголовке Authorization: Bearer <key>.",
      ),
    };
  }

  const workspaceId = await withSystem(() => resolveApiKeyWorkspace(getDb(), token));
  const actor = workspaceId
    ? await withWorkspace(workspaceId, () => resolveApiKeyActor(getDb(), token))
    : null;
  if (!actor) {
    return {
      ok: false,
      response: apiErrorResponse(
        "invalid_api_key",
        401,
        "Ключ не найден, отозван или его владелец заблокирован.",
      ),
    };
  }

  if (!apiKeyHasScope(actor.scopes, "read")) {
    return {
      ok: false,
      response: apiErrorResponse(
        "insufficient_scope",
        403,
        "Ключу не выдан scope read.",
      ),
    };
  }

  // Общий счётчик в PostgreSQL: лимит един для всех web-инстансов.
  const decision = await consumeDbRateLimit(getDb(), {
    key: hashedRateLimitKey("api_key", actor.keyId),
    limit: actor.rateLimit,
  });
  const headers = rateLimitHeaders(decision);

  if (!decision.allowed) {
    return {
      ok: false,
      response: apiErrorResponse(
        "rate_limited",
        429,
        `Лимит ${decision.limit} запросов в минуту. Повторите через ${decision.retryAfterSeconds} с.`,
        { ...headers, "Retry-After": String(decision.retryAfterSeconds) },
      ),
    };
  }

  // Побочный эффект для аудита; на ответ не влияет.
  await withWorkspace(actor.workspaceId, () => touchApiKeyLastUsed(getDb(), actor.keyId));

  return { ok: true, actor, headers };
}
