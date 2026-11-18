import { redactDeep } from "@seo/shared";

/**
 * JSON-логгер worker-а. Поля проходят redactDeep (§8): Cookie/токены/секретные
 * query-параметры не попадают в stdout даже при ошибке обработчика.
 */

export type LogLevel = "debug" | "info" | "warn" | "error";

const LEVEL_WEIGHT: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

export interface Logger {
  child(fields: Record<string, unknown>): Logger;
  debug(message: string, fields?: Record<string, unknown>): void;
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
}

export interface LoggerOptions {
  name: string;
  level?: LogLevel;
  fields?: Record<string, unknown>;
  sink?: (line: string) => void;
  now?: () => Date;
}

export function createLogger(options: LoggerOptions): Logger {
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
    child: (fields) => createLogger({ ...options, fields: { ...base, ...fields } }),
    debug: (message, fields) => emit("debug", message, fields),
    info: (message, fields) => emit("info", message, fields),
    warn: (message, fields) => emit("warn", message, fields),
    error: (message, fields) => emit("error", message, fields),
  };
}

export const silentLogger: Logger = createLogger({
  name: "silent",
  level: "error",
  sink: () => undefined,
});
