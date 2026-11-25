import { RU_STOPWORDS, lemma, tokenize } from "@seo/shared";
import type { Env } from "@seo/shared";
import { LlmError } from "./types";

/**
 * F-T3-02: порт EmbeddingProvider. Домен не знает ни про БД, ни про сеть:
 * провайдеров два — локальный детерминированный (feature hashing) и
 * OpenAI-совместимый `/embeddings`. Без ключа всегда работает локальный,
 * поэтому «похожесть по смыслу» не изображается там, где её нет: локальный
 * вектор — это лексическая подпись лемм, а не семантическая модель.
 */

export interface EmbeddingProvider {
  readonly model: string;
  readonly dimensions: number;
  embed(texts: readonly string[]): Promise<number[][]>;
}

export const LOCAL_EMBEDDING_DIMENSIONS = 256;

/** Косинусная близость; 0 при вырожденных векторах (не «1 по умолчанию»). */
export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  const length = Math.min(a.length, b.length);
  if (length === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < length; i += 1) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    dot += x * y;
    normA += x * x;
    normB += y * y;
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

/** Стабильный 32-битный хэш (FNV-1a), без Node-only API. */
function fnv1a(value: string, seed: number): number {
  let hash = seed >>> 0;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/** Леммы текста без стоп-слов; та же нормализация, что в retrieval. */
function embeddingTerms(text: string): string[] {
  const out: string[] = [];
  for (const raw of tokenize(text)) {
    if (raw.length < 2 || RU_STOPWORDS.has(raw)) continue;
    const value = lemma(raw);
    if (value.length > 0 && !RU_STOPWORDS.has(value)) out.push(value);
  }
  return out;
}

/**
 * Feature hashing с подписью: коллизии гасятся случайным знаком, вес —
 * sqrt(tf), затем L2-нормализация. Один и тот же текст даёт один и тот же
 * вектор (детерминированность §28).
 */
export function localEmbed(text: string, dimensions = LOCAL_EMBEDDING_DIMENSIONS): number[] {
  const vector = new Array<number>(dimensions).fill(0);
  const counts = new Map<string, number>();
  for (const term of embeddingTerms(text)) counts.set(term, (counts.get(term) ?? 0) + 1);
  for (const [term, count] of counts) {
    const hash = fnv1a(term, 0x811c9dc5);
    const index = hash % dimensions;
    const sign = (fnv1a(term, 0x01000193) & 1) === 0 ? 1 : -1;
    vector[index] = (vector[index] ?? 0) + sign * Math.sqrt(count);
  }
  const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
  return norm === 0 ? vector : vector.map((value) => value / norm);
}

export function createLocalEmbeddingProvider(
  dimensions = LOCAL_EMBEDDING_DIMENSIONS,
): EmbeddingProvider {
  return {
    model: "local-hashing-v1",
    dimensions,
    async embed(texts) {
      return texts.map((text) => localEmbed(text, dimensions));
    },
  };
}

export interface OpenAiEmbeddingConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  dimensions: number;
  timeoutMs?: number;
}

export function createOpenAiCompatibleEmbeddingProvider(
  config: OpenAiEmbeddingConfig,
): EmbeddingProvider {
  const base = config.baseUrl.replace(/\/+$/, "");
  return {
    model: config.model,
    dimensions: config.dimensions,
    async embed(texts) {
      if (texts.length === 0) return [];
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), config.timeoutMs ?? 60_000);
      try {
        const response = await fetch(`${base}/embeddings`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${config.apiKey}`,
          },
          body: JSON.stringify({ model: config.model, input: texts }),
          signal: controller.signal,
        });
        if (!response.ok) {
          throw new LlmError(
            "provider_unavailable",
            `embeddings: HTTP ${response.status}`,
          );
        }
        const body = (await response.json()) as {
          data?: Array<{ index?: number; embedding?: number[] }>;
        };
        const rows = [...(body.data ?? [])].sort(
          (left, right) => (left.index ?? 0) - (right.index ?? 0),
        );
        if (rows.length !== texts.length) {
          throw new LlmError("invalid_output", "embeddings: число векторов не совпало с входом");
        }
        return rows.map((row, index) => {
          const vector = row.embedding;
          if (!Array.isArray(vector) || vector.length === 0) {
            throw new LlmError("invalid_output", `embeddings: пустой вектор #${index}`);
          }
          return vector;
        });
      } catch (error) {
        if (error instanceof LlmError) throw error;
        throw new LlmError(
          "provider_unavailable",
          `embeddings: ${error instanceof Error ? error.message : String(error)}`,
        );
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

/** Выбор провайдера из env: без ключа/базового URL — локальный. */
export function createEmbeddingProvider(env: Env): EmbeddingProvider {
  if (
    env.EMBEDDING_PROVIDER === "openai" &&
    env.EMBEDDING_API_KEY &&
    env.EMBEDDING_BASE_URL
  ) {
    return createOpenAiCompatibleEmbeddingProvider({
      baseUrl: env.EMBEDDING_BASE_URL,
      apiKey: env.EMBEDDING_API_KEY,
      model: env.EMBEDDING_MODEL || "text-embedding-3-small",
      dimensions: env.EMBEDDING_DIMENSIONS,
    });
  }
  return createLocalEmbeddingProvider(LOCAL_EMBEDDING_DIMENSIONS);
}
