import { eq } from "drizzle-orm";
import {
  assertCacheRecord,
  assertTaskScope,
  buildLlmCacheKey,
  type LlmCacheRecord,
  type CacheScope,
} from "@seo/shared";
import type { Database } from "../client";
import { llmCache } from "../schema/index";

/**
 * Единственная точка записи llm_cache (§9.12).
 * Allowlist и scope-инварианты проверяются ТОЛЬКО здесь (§28.56).
 */

export interface GetLlmCacheInput {
  taskKind: string;
  scope: CacheScope;
  projectId: string | null;
  inputHash: string;
  promptVersion: string;
  model: string;
}

export async function getLlmCache(
  db: Database,
  input: GetLlmCacheInput,
): Promise<{ output: unknown; cost: number } | null> {
  assertTaskScope(input.taskKind, input.scope);
  const key = buildLlmCacheKey(input);
  const rows = await db
    .select({ output: llmCache.output, cost: llmCache.cost })
    .from(llmCache)
    .where(eq(llmCache.keySha256, key))
    .limit(1);
  const row = rows[0];
  return row ? { output: row.output, cost: row.cost } : null;
}

export interface PutLlmCacheInput {
  taskKind: string;
  scope: CacheScope;
  projectId: string | null;
  inputHash: string;
  promptVersion: string;
  model: string;
  output: unknown;
  cost: number;
}

export async function putLlmCache(db: Database, input: PutLlmCacheInput): Promise<string> {
  assertTaskScope(input.taskKind, input.scope);
  const keySha256 = buildLlmCacheKey(input);

  const record: LlmCacheRecord =
    input.scope === "client"
      ? {
          keySha256,
          scope: "client",
          projectId: input.projectId as string,
          model: input.model,
          promptVersion: input.promptVersion,
          inputHash: input.inputHash,
          output: input.output,
          cost: input.cost,
        }
      : {
          keySha256,
          scope: "reference",
          projectId: null,
          model: input.model,
          promptVersion: input.promptVersion,
          inputHash: input.inputHash,
          output: input.output,
          cost: input.cost,
        };

  assertCacheRecord(record);

  await db
    .insert(llmCache)
    .values({
      keySha256: record.keySha256,
      scope: record.scope,
      projectId: record.projectId,
      model: record.model,
      promptVersion: record.promptVersion,
      inputHash: record.inputHash,
      output: record.output,
      cost: record.cost,
    })
    .onConflictDoUpdate({
      target: llmCache.keySha256,
      set: { output: record.output, cost: record.cost },
    });

  return keySha256;
}

/** Удалённый проект не оставляет своих llm_cache строк (§28.35) — FK CASCADE + явная очистка. */
export async function purgeProjectLlmCache(db: Database, projectId: string): Promise<number> {
  const deleted = await db.delete(llmCache).where(eq(llmCache.projectId, projectId)).returning({
    key: llmCache.keySha256,
  });
  return deleted.length;
}
