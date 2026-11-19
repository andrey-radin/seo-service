import { toJSONSchema, type ZodType } from "zod";
import { type LlmBudget, estimateTokens } from "./budget";
import {
  LlmError,
  type LlmCompletion,
  type LlmCompletionOptions,
  type LlmMessage,
  type LlmModelInfo,
  type LlmProvider,
  type LlmUsage,
  type StructuredCompletion,
  type StructuredInput,
} from "./types";

/**
 * Адаптер A (§9.5): [OI]-совместимый inference API (`/models`, `/chat/completions`).
 * Работает с любым OpenAI-совместимым шлюзом (в т.ч. plusvibe) — модель приходит
 * строкой, каталог синхронизируется из `/models`. Никаких хардкодов семейств (§9.1).
 */

export interface FetchResponseLike {
  ok: boolean;
  status: number;
  headers?: { get(name: string): string | null };
  text(): Promise<string>;
  json(): Promise<unknown>;
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<FetchResponseLike>;

export interface OpenAiCompatibleConfig {
  /** База вида `https://host/v1` (без завершающего слеша). */
  baseUrl: string;
  apiKey?: string;
  /** Модель по умолчанию (каталог llm_models / env LLM_MODEL). */
  model: string;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
  userAgent?: string;
  sessionId?: string;
  /** Провайдер принимает response_format json_schema (structured output). */
  supportsJsonSchema?: boolean;
  budget?: LlmBudget;
  maxRetries?: number;
}

interface ChatCompletionBody {
  choices?: Array<{
    message?: { content?: unknown };
    finish_reason?: string | null;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
  model?: string;
}

const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_RETRIES = 2;

function normalizeBase(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, "");
  if (!trimmed) throw new Error("baseUrl is required");
  return trimmed;
}

function asText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) =>
        part && typeof part === "object" && "text" in part ? String((part as { text: unknown }).text) : "",
      )
      .join("");
  }
  return content == null ? "" : String(content);
}

function parseUsage(body: ChatCompletionBody, fallbackPrompt: number, text: string): LlmUsage {
  const promptTokens = Number(body.usage?.prompt_tokens ?? fallbackPrompt) || 0;
  const completionTokens = Number(body.usage?.completion_tokens ?? estimateTokens(text)) || 0;
  const totalTokens = Number(body.usage?.total_tokens ?? promptTokens + completionTokens) || 0;
  return { promptTokens, completionTokens, totalTokens };
}

async function readErrorBody(response: FetchResponseLike): Promise<string> {
  try {
    return (await response.text()).replace(/\s+/g, " ").trim().slice(0, 300);
  } catch {
    return "";
  }
}

function mapHttpError(status: number, body: string): LlmError {
  const suffix = body ? `: ${body}` : "";
  if (status === 401 || status === 403) {
    return new LlmError("unauthorized", `LLM unauthorized (HTTP ${status})${suffix}`, { status });
  }
  if (status === 429) {
    return new LlmError("rate_limited", `LLM rate limited (HTTP 429)${suffix}`, { status, retryable: true });
  }
  if (status >= 500) {
    return new LlmError("provider_unavailable", `LLM provider error (HTTP ${status})${suffix}`, {
      status,
      retryable: true,
    });
  }
  return new LlmError("bad_request", `LLM request rejected (HTTP ${status})${suffix}`, { status });
}

function stripJsonFences(raw: string): string {
  const text = raw.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(text);
  return fenced ? fenced[1]!.trim() : text;
}

export function createOpenAiCompatibleProvider(config: OpenAiCompatibleConfig): LlmProvider {
  const base = normalizeBase(config.baseUrl);
  const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxRetries = config.maxRetries ?? DEFAULT_RETRIES;
  const userAgent = config.userAgent ?? "seo-service/1.0";
  const fetchImpl: FetchLike =
    config.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);

  async function postOnce(
    body: Record<string, unknown>,
    options: LlmCompletionOptions | undefined,
  ): Promise<LlmCompletion> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options?.timeoutMs ?? timeoutMs);
    const sessionId = options?.sessionId ?? config.sessionId;
    try {
      const response = await fetchImpl(`${base}/chat/completions`, {
        method: "POST",
        signal: controller.signal,
        headers: {
          "content-type": "application/json",
          "user-agent": userAgent,
          ...(config.apiKey ? { authorization: `Bearer ${config.apiKey}` } : {}),
          ...(sessionId ? { "x-opencode-session": sessionId } : {}),
        },
        body: JSON.stringify(body),
      });
      if (!response.ok) {
        throw mapHttpError(response.status, await readErrorBody(response));
      }
      const parsed = (await response.json()) as ChatCompletionBody;
      const choice = parsed.choices?.[0];
      const text = asText(choice?.message?.content);
      if (!text) {
        const finishReason = choice?.finish_reason ?? null;
        throw new LlmError(
          "provider_unavailable",
          finishReason === "length"
            ? "LLM returned empty content (finish_reason=length): reasoning model consumed max_tokens; raise maxTokens"
            : "LLM returned empty content",
          { retryable: false },
        );
      }
      const usage = parseUsage(parsed, 0, text);
      const costUsd = config.budget
        ? config.budget.recordUsage(usage.promptTokens, usage.completionTokens)
        : 0;
      return {
        text,
        model: parsed.model ?? String(body.model ?? config.model),
        usage,
        costUsd,
        finishReason: choice?.finish_reason ?? null,
      };
    } catch (error) {
      if (error instanceof LlmError) throw error;
      const aborted = (error as { name?: string })?.name === "AbortError";
      if (aborted) {
        throw new LlmError("timeout", `LLM timeout after ${options?.timeoutMs ?? timeoutMs}ms`, {
          retryable: true,
        });
      }
      throw new LlmError(
        "provider_unavailable",
        `LLM network error: ${error instanceof Error ? error.message : String(error)}`,
        { retryable: true },
      );
    } finally {
      clearTimeout(timer);
    }
  }

  async function complete(
    messages: readonly LlmMessage[],
    options: LlmCompletionOptions = {},
    extraBody: Record<string, unknown> = {},
  ): Promise<LlmCompletion> {
    const model = options.model ?? config.model;
    const maxTokens = options.maxTokens ?? 4096;
    if (config.budget) {
      const promptTokens = messages.reduce((sum, message) => sum + estimateTokens(message.content), 0);
      config.budget.assertCanSpend(promptTokens, maxTokens);
    }
    const body: Record<string, unknown> = {
      model,
      messages: messages.map((message) => ({ role: message.role, content: message.content })),
      max_tokens: maxTokens,
      stream: false,
      ...extraBody,
    };
    if (options.temperature !== undefined) body.temperature = options.temperature;

    let lastError: LlmError | null = null;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        return await postOnce(body, options);
      } catch (error) {
        const llmError =
          error instanceof LlmError
            ? error
            : new LlmError("provider_unavailable", String(error));
        lastError = llmError;
        if (!llmError.retryable || attempt === maxRetries) throw llmError;
      }
    }
    throw lastError ?? new LlmError("provider_unavailable", "LLM call failed");
  }

  async function completeStructured<T>(input: StructuredInput<T>): Promise<StructuredCompletion<T>> {
    const maxPlainRetries = input.maxRetries ?? maxRetries;
    const schema = input.schema;
    let jsonSchema: Record<string, unknown> | null = null;
    if (config.supportsJsonSchema) {
      try {
        jsonSchema = toJSONSchema(schema as ZodType) as Record<string, unknown>;
      } catch {
        jsonSchema = null;
      }
    }

    const instruction: LlmMessage = {
      role: "system",
      content:
        "Respond with a single JSON value only. No prose, no markdown fences. " +
        "The value must validate against the provided JSON schema.",
    };
    let messages: LlmMessage[] = [instruction, ...input.messages];
    let retries = 0;

    for (;;) {
      const options: LlmCompletionOptions = { ...input.options };
      const extraBody: Record<string, unknown> = {};
      if (jsonSchema) {
        extraBody.response_format = {
          type: "json_schema",
          json_schema: {
            name: input.schemaName ?? "result",
            schema: jsonSchema,
            strict: true,
          },
        };
      }
      const completion = await complete(messages, options, extraBody);
      let candidate: unknown;
      try {
        candidate = JSON.parse(stripJsonFences(completion.text));
      } catch {
        candidate = undefined;
      }
      const parsed = schema.safeParse(candidate);
      if (parsed.success) {
        return { value: parsed.data, completion, retries };
      }
      if (retries >= maxPlainRetries) {
        throw new LlmError(
          "invalid_output",
          `LLM structured output invalid after ${retries + 1} attempt(s): ${parsed.error.issues
            .map((issue) => issue.message)
            .join("; ")}`,
        );
      }
      retries++;
      messages = [
        ...messages,
        { role: "assistant", content: completion.text },
        {
          role: "user",
          content: `Your previous answer was not valid JSON for the schema: ${parsed.error.issues
            .map((issue) => `${issue.path.join(".") || "(root)"} ${issue.message}`)
            .join("; ")}. Return only corrected JSON.`,
        },
      ];
    }
  }

  async function listModels(): Promise<LlmModelInfo[]> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(`${base}/models`, {
        method: "GET",
        signal: controller.signal,
        headers: {
          "user-agent": userAgent,
          ...(config.apiKey ? { authorization: `Bearer ${config.apiKey}` } : {}),
        },
      });
      if (!response.ok) throw mapHttpError(response.status, await readErrorBody(response));
      const body = (await response.json()) as { data?: Array<Record<string, unknown>> };
      const items = Array.isArray(body.data) ? body.data : [];
      return items
        .map((item) => ({
          id: String(item.id ?? ""),
          ownedBy: item.owned_by == null ? null : String(item.owned_by),
          created: typeof item.created === "number" ? item.created : null,
        }))
        .filter((item) => item.id.length > 0);
    } catch (error) {
      if (error instanceof LlmError) throw error;
      const aborted = (error as { name?: string })?.name === "AbortError";
      throw new LlmError(
        aborted ? "timeout" : "provider_unavailable",
        aborted ? "LLM models request timed out" : `LLM models request failed: ${String(error)}`,
      );
    } finally {
      clearTimeout(timer);
    }
  }

  return { name: "openai-compatible", listModels, complete, completeStructured };
}
