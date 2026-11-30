const SCHEMA_DRIFT_CODES = new Set(["42P01", "42703", "42883"]);

export function databaseErrorCode(error: unknown): string | null {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current && typeof current === "object"; depth += 1) {
    const record = current as { code?: unknown; cause?: unknown };
    if (typeof record.code === "string") return record.code;
    current = record.cause;
  }
  return null;
}

export function isDatabaseSchemaError(error: unknown): boolean {
  const code = databaseErrorCode(error);
  return code !== null && SCHEMA_DRIFT_CODES.has(code);
}
