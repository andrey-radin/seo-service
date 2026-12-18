import { sha256Hex } from "../ids";

/**
 * LLM-кэш (§9.12). Ключ включает project_id — переиспользование между проектами запрещено (§28.34).
 * Allowlist проверяется ТОЛЬКО в репозитории (packages/db), не в LlmProvider (§28.56).
 */

export const REFERENCE_ALLOWLIST = [
  "reference.dictionary_suggest",
  "reference.intent_calibration",
  "reference.template_generation",
] as const;

export type ReferenceTaskKind = (typeof REFERENCE_ALLOWLIST)[number];

export type CacheScope = "client" | "reference";

export type LlmCacheDescriptor =
  | { scope: "client"; projectId: string }
  | { scope: "reference"; projectId: null };

export class LlmCacheScopeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LlmCacheScopeError";
  }
}

export interface LlmCacheKeyInput {
  scope: CacheScope;
  projectId: string | null;
  inputHash: string;
  promptVersion: string;
  model: string;
}

export function buildLlmCacheKey(input: LlmCacheKeyInput): string {
  if (input.scope === "client" && !input.projectId) {
    throw new LlmCacheScopeError("llm_cache scope=client requires project_id");
  }
  if (input.scope === "reference" && input.projectId) {
    throw new LlmCacheScopeError("llm_cache scope=reference forbids project_id");
  }
  if (!input.inputHash) {
    throw new LlmCacheScopeError("inputHash is required");
  }
  if (!input.promptVersion) {
    throw new LlmCacheScopeError("promptVersion is required");
  }
  if (!input.model) {
    throw new LlmCacheScopeError("model is required");
  }
  return sha256Hex(
    `${input.projectId ?? ""}|${input.inputHash}|${input.promptVersion}|${input.model}`,
  );
}

export function isReferenceTask(taskKind: string): taskKind is ReferenceTaskKind {
  return (REFERENCE_ALLOWLIST as readonly string[]).includes(taskKind);
}

/**
 * Инвариант: scope=reference ⇔ task_kind ∈ REFERENCE_ALLOWLIST.
 * Любая задача вне allowlist обязана идти как scope=client.
 */
export function assertTaskScope(taskKind: string, scope: CacheScope): void {
  const reference = isReferenceTask(taskKind);
  if (reference && scope !== "reference") {
    throw new LlmCacheScopeError(
      `task "${taskKind}" is in REFERENCE_ALLOWLIST and must use scope=reference`,
    );
  }
  if (!reference && scope === "reference") {
    throw new LlmCacheScopeError(
      `task "${taskKind}" is not in REFERENCE_ALLOWLIST; scope=reference is forbidden (use client)`,
    );
  }
}

/** Дискриминированный union для записи в llm_cache. */
export type LlmCacheRecord =
  | {
      keySha256: string;
      scope: "client";
      projectId: string;
      model: string;
      promptVersion: string;
      inputHash: string;
      output: unknown;
      cost: number;
    }
  | {
      keySha256: string;
      scope: "reference";
      projectId: null;
      model: string;
      promptVersion: string;
      inputHash: string;
      output: unknown;
      cost: number;
    };

export function assertCacheRecord(record: LlmCacheRecord): void {
  if (record.scope === "client" && !record.projectId) {
    throw new LlmCacheScopeError("client cache record requires projectId");
  }
  if (record.scope === "reference" && record.projectId !== null) {
    throw new LlmCacheScopeError("reference cache record must have projectId=null");
  }
}
