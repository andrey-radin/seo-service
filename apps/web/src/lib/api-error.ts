import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { ForbiddenError, NotFoundError } from "@seo/db";
import { isDatabaseSchemaError } from "./db-errors";
import { logRequestError } from "./logger";

/**
 * Единый error-mapper для UI API-роутов (docs/specs/backend-hardening.md).
 * Доменные ошибки → понятный статус; неизвестное → structured-лог + 500.
 * `contentError` в content-api.ts остаётся — у контента свой набор ошибок.
 */
export function uiApiError(
  error: unknown,
  context: { route: string; request?: Request },
): NextResponse {
  if (error instanceof NotFoundError) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }
  if (error instanceof ForbiddenError) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }
  if (error instanceof ZodError) {
    return NextResponse.json(
      { error: "validation", issues: error.issues.map((i) => i.message) },
      { status: 400 },
    );
  }
  if (isDatabaseSchemaError(error)) {
    return NextResponse.json(
      { error: "db_schema_drift", message: "База данных требует обновления: примените миграции проекта." },
      { status: 503 },
    );
  }
  logRequestError(context.route, error, context.request);
  return NextResponse.json({ error: "internal" }, { status: 500 });
}

/**
 * Обёртка route handler'а: всё, что не поймали доменные мапперы внутри,
 * уходит в uiApiError — structured-лог + JSON 500 вместо дефолтного
 * HTML-падения Next.js. Сигнатура сохраняется (params-контекст и т.п.).
 */
export function withUiApiError<A extends unknown[]>(
  route: string,
  handler: (request: Request, ...args: A) => Promise<Response | undefined>,
): (request: Request, ...args: A) => Promise<Response> {
  return async (request: Request, ...args: A): Promise<Response> => {
    try {
      const response = await handler(request, ...args);
      // Некоторые legacy-хендлеры могут «провалиться» без return —
      // для Next.js это ошибка, отдаём честный 500 вместо undefined.
      if (response === undefined) {
        return uiApiError(new Error("Route handler returned no response"), {
          route,
          request,
        });
      }
      return response;
    } catch (error) {
      return uiApiError(error, { route, request });
    }
  };
}
