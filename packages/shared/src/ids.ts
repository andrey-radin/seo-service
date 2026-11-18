import { createHash, randomUUID } from "node:crypto";

export function sha256Hex(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

export function uuidv4(): string {
  return randomUUID();
}

const NIL_UUID = "00000000-0000-0000-0000-000000000000";

export function nilUuid(): string {
  return NIL_UUID;
}

/**
 * Стабильная сериализация для хэшей (rules-manifest, idempotency, LLM cache).
 * Ключи сортируются, undefined отбрасывается, массивы сохраняют порядок.
 */
export function stableStringify(value: unknown): string {
  return JSON.stringify(sortValue(value));
}

function sortValue(value: unknown): unknown {
  if (value === null || typeof value !== "object") {
    if (typeof value === "number" && !Number.isFinite(value)) {
      throw new Error("stableStringify: non-finite number");
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => (item === undefined ? null : sortValue(item)));
  }
  const record = value as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(record).sort()) {
    const item = record[key];
    if (item === undefined) continue;
    sorted[key] = sortValue(item);
  }
  return sorted;
}

export function contentHash(value: unknown): string {
  return sha256Hex(stableStringify(value));
}

/** Идемпотентный ключ unit-джобы: run-scoped, стабильный между ретраями постановки. */
export function idempotencyKey(parts: {
  runId: string;
  kind: string;
  unitIndex?: number | null;
  discriminator?: string | null;
}): string {
  return sha256Hex(
    stableStringify({
      run: parts.runId,
      kind: parts.kind,
      unit: parts.unitIndex ?? null,
      discriminator: parts.discriminator ?? null,
    }),
  );
}
