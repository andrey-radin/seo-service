import type { JobKind } from "./contracts/common";

/**
 * Размеры чанков при вставке unit-джоб (ТЗ §6).
 * >1000 строк в одной транзакции запрещено (§28.54).
 */
export const JOB_INSERT_CHUNK_SIZE = 1000;

export const CHUNK_SIZES: Readonly<Partial<Record<JobKind, number>>> = {
  crawl: 1000,
  serp_collect: 500,
  serp_position_check: 500,
  neuro_check: 200,
};

export function chunkSizeFor(kind: JobKind, envOverride?: number): number {
  const override = CHUNK_SIZES[kind];
  const candidate = override ?? envOverride ?? JOB_INSERT_CHUNK_SIZE;
  if (!Number.isInteger(candidate) || candidate < 1) {
    throw new Error(`Invalid chunk size: ${candidate}`);
  }
  return Math.min(candidate, JOB_INSERT_CHUNK_SIZE);
}

export function chunkArray<T>(items: readonly T[], size: number): T[][] {
  if (!Number.isInteger(size) || size < 1) {
    throw new Error(`Invalid chunk size: ${size}`);
  }
  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }
  return chunks;
}

/** Смета количества чанков — для pre-flight проверки и UI. */
export function plannedChunkCount(kind: JobKind, unitCount: number, envOverride?: number): number {
  if (!Number.isInteger(unitCount) || unitCount < 0) {
    throw new Error(`Invalid unit count: ${unitCount}`);
  }
  return Math.ceil(unitCount / chunkSizeFor(kind, envOverride));
}
