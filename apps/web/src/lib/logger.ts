import { redactDeep } from "@seo/shared";

/**
 * JSON-логгер web-процесса — порт worker-логгера. Поля проходят
 * redactDeep: Cookie/токены/секретные query-параметры не попадают
 * в stdout даже при ошибке route handler'а.
 */

export type LogLevel = "debug" | "info" | "warn" | "error";

const LEVEL_WEIGHT: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

export interface WebLogger {
  child(fields: Record<string, unknown>): WebLogger;
  debug(message: string, fields?: Record<string, unknown>): void;
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
}

export interface WebLoggerOptions {
  name: string;
  level?: LogLevel;
  fields?: Record<string, unknown>;
  sink?: (line: string) => void;
  now?: () => Date;
}

export function createWebLogger(options: WebLoggerOptions): WebLogger {
  const level = options.level ?? "info";
  const sink = options.sink ?? ((line: string) => process.stdout.write(`${line}\n`));
  const now = options.now ?? (() => new Date());
  const base = options.fields ?? {};

  const emit = (
    entryLevel: LogLevel,
    message: string,
    fields?: Record<string, unknown>,
  ): void => {
    if (LEVEL_WEIGHT[entryLevel] < LEVEL_WEIGHT[level]) return;
    const record = {
      ts: now().toISOString(),
      level: entryLevel,
      logger: options.name,
      msg: message,
      ...(redactDeep({ ...base, ...fields }) as Record<string, unknown>),
    };
    try {
      sink(JSON.stringify(record));
    } catch {
      sink(JSON.stringify({ ts: record.ts, level: entryLevel, logger: options.name, msg: message }));
    }
  };

  return {
    child: (fields) => createWebLogger({ ...options, fields: { ...base, ...fields } }),
    debug: (message, fields) => emit("debug", message, fields),
    info: (message, fields) => emit("info", message, fields),
    warn: (message, fields) => emit("warn", message, fields),
    error: (message, fields) => emit("error", message, fields),
  };
}

const globalForLogger = globalThis as unknown as { __seoWebLogger?: WebLogger };

/** Общий логгер процесса (HMR-safe, как пул БД). */
export function webLogger(): WebLogger {
  if (!globalForLogger.__seoWebLogger) {
    const level = process.env.LOG_LEVEL as LogLevel | undefined;
    globalForLogger.__seoWebLogger = createWebLogger({
      name: "web",
      ...(level && level in LEVEL_WEIGHT ? { level } : {}),
    });
  }
  return globalForLogger.__seoWebLogger;
}

function errorFields(error: unknown): Record<string, unknown> {
  if (error instanceof Error) {
    return {
      errorName: error.name,
      errorMessage: error.message,
      stack: error.stack?.slice(0, 2000),
    };
  }
  return { errorMessage: String(error) };
}

/**
 * Ошибка, дошедшая до границы route handler'а: пишем structured-лог
 * с request-id/method/path и возвращаем единый 500 для клиента.
 */
export function logRequestError(
  route: string,
  error: unknown,
  request?: Request,
): void {
  webLogger().error("unhandled route error", {
    route,
    requestId: request?.headers.get("x-request-id") ?? undefined,
    method: request?.method,
    path: request ? new URL(request.url).pathname : undefined,
    ...errorFields(error),
  });
}
