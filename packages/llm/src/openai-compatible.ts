import { toJSONSchema, type ZodType } from "zod";
import {
  type LlmBudgetGuard,
  type LlmBudgetReservation,
  estimateTokens,
} from "./budget";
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
  budget?: LlmBudgetGuard;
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

function invalidUsage(detail: string): never {
  throw new LlmError("provider_unavailable", `LLM provider returned invalid token usage: ${detail}`, {
    retryable: false,
  });
}

function readTokenCount(value: unknown, field: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value) || !Number.isInteger(value) || value < 0) {
    invalidUsage(`${field} must be a finite non-negative integer`);
  }
  return value;
}

function parseUsage(body: ChatCompletionBody, fallbackPrompt: number, text: string): LlmUsage {
  const reportedPrompt = readTokenCount(body.usage?.prompt_tokens, "prompt_tokens");
  const reportedCompletion = readTokenCount(body.usage?.completion_tokens, "completion_tokens");
  const reportedTotal = readTokenCount(body.usage?.total_tokens, "total_tokens");
  let promptTokens = reportedPrompt ?? fallbackPrompt;
  let completionTokens = reportedCompletion ?? estimateTokens(text);

  if (reportedTotal !== undefined) {
    if (reportedPrompt === undefined && reportedCompletion === undefined) {
      if (reportedTotal !== 0) invalidUsage("total_tokens cannot be split without prompt/completion usage");
      promptTokens = 0;
      completionTokens = 0;
    } else if (reportedPrompt !== undefined && reportedCompletion === undefined) {
      completionTokens = reportedTotal - promptTokens;
    } else if (reportedPrompt === undefined && reportedCompletion !== undefined) {
      promptTokens = reportedTotal - completionTokens;
    } else {
      if (promptTokens + completionTokens > reportedTotal) {
        invalidUsage("prompt_tokens + completion_tokens exceeds total_tokens");
      }
      // total_tokens is the billed upper bound; some compatible providers omit
      // part of completion usage (for example reasoning tokens) from that field.
      completionTokens = reportedTotal - promptTokens;
    }
  }

  const totalTokens = reportedTotal ?? promptTokens + completionTokens;
  if (
    !Number.isFinite(promptTokens) || !Number.isInteger(promptTokens) || promptTokens < 0 ||
    !Number.isFinite(completionTokens) || !Number.isInteger(completionTokens) || completionTokens < 0 ||
    !Number.isFinite(totalTokens) || !Number.isInteger(totalTokens) || totalTokens < 0
  ) {
    invalidUsage("derived token counts are inconsistent");
  }
  return { promptTokens, completionTokens, totalTokens };
}

function hasNonZeroReportedUsage(body: ChatCompletionBody): boolean {
  const usage = body.usage;
  // Chat Completions includes cached input tokens in prompt_tokens; the budget
  // contract prices the reported prompt/completion totals.
  return !!usage && [usage.prompt_tokens, usage.completion_tokens, usage.total_tokens]
    .some((value) => Number(value) > 0);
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
  if (config.budget?.reserve) {
    if (!config.budget.settle || !config.budget.refund) {
      throw new Error("A reserving LLM budget must implement settle() and refund()");
    }
  } else if (config.budget && !config.budget.recordUsage) {
    throw new Error("An LLM budget must implement recordUsage() or reserve/settle/refund()");
  }

  async function postOnce(
    body: Record<string, unknown>,
    options: LlmCompletionOptions | undefined,
    taskKind?: string,
  ): Promise<LlmCompletion> {
    const budget = config.budget;
    const model = String(body.model ?? config.model);
    const maxTokens = Number(body.max_tokens ?? 4096);
    const messages = body.messages as Array<{ content?: unknown }>;
    const promptTokens = messages.reduce((sum, message) => sum + estimateTokens(asText(message.content)), 0);
    // A fresh reservation per HTTP attempt prevents retries and concurrent
    // workers from sharing the same remaining budget.
    let reservation: LlmBudgetReservation | null = null;
    if (budget?.reserve) {
      try {
        reservation = await budget.reserve({ model, promptTokens, maxOutputTokens: maxTokens, taskKind });
      } catch (error) {
        if (error instanceof LlmError && error.code === "budget_exceeded") throw error;
        // A durable reserve may have committed before its response was lost.
        // An unknown outcome must not trigger a second reservation attempt.
        throw new LlmError(
          "provider_unavailable",
          `LLM budget reservation failed: ${error instanceof Error ? error.message : String(error)}`,
          { retryable: false },
        );
      }
    }
    let accountingStarted = false;
    let accountingFailed = false;
    let usageValidationFailed = false;
    let responseError: LlmError | null = null;
    const accountUsage = async (usage: LlmUsage): Promise<number> => {
      if (reservation) {
        if (!budget?.settle) {
          throw new LlmError("provider_unavailable", "LLM budget settlement is unavailable", {
            retryable: false,
          });
        }
        // Once settlement starts its outcome may be ambiguous (for example, a
        // committed transaction with a lost response). Do not refund or retry
        // the provider call; the store remains responsible for reconciliation.
        accountingStarted = true;
        try {
          return await budget.settle(reservation, usage);
        } catch (error) {
          accountingFailed = true;
          throw error;
        }
      }
      if (budget?.recordUsage) {
        accountingStarted = true;
        try {
          return await budget.recordUsage(usage.promptTokens, usage.completionTokens);
        } catch (error) {
          accountingFailed = true;
          throw error;
        }
      }
      return 0;
    };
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
      let usage: LlmUsage;
      try {
        usage = parseUsage(parsed, promptTokens, text);
      } catch (error) {
        usageValidationFailed = true;
        throw error;
      }
      if (!text) {
        const finishReason = choice?.finish_reason ?? null;
        responseError = new LlmError(
          "provider_unavailable",
          finishReason === "length"
            ? "LLM returned empty content (finish_reason=length): reasoning model consumed max_tokens; raise maxTokens"
            : "LLM returned empty content",
          { retryable: false },
        );
        // HTTP 200 can still be billable when no usable text was returned.
        // Estimates are not evidence of payment for a failed attempt, so only
        // explicit non-zero provider usage is settled before raising the error.
        if (hasNonZeroReportedUsage(parsed)) await accountUsage(usage);
        throw responseError;
      }
      const costUsd = await accountUsage(usage);
      return {
        text,
        model: parsed.model ?? String(body.model ?? config.model),
        usage,
        costUsd,
        finishReason: choice?.finish_reason ?? null,
      };
    } catch (error) {
      // Invalid usage after HTTP 200 may still correspond to a paid request.
      // Keep the reservation for reconciliation instead of refunding it.
      if (reservation && !accountingStarted && !usageValidationFailed) {
        try {
          if (!budget?.refund) throw new Error("LLM budget refund is unavailable");
          await budget.refund(
            reservation,
            `llm_attempt_failed:${error instanceof LlmError ? error.code : "provider_unavailable"}`,
          );
        } catch (refundError) {
          throw new LlmError(
            "provider_unavailable",
            `LLM budget refund failed: ${refundError instanceof Error ? refundError.message : String(refundError)}`,
            { retryable: false },
          );
        }
      }
      if (accountingFailed) {
        const action = reservation ? "settlement" : "usage accounting";
        throw new LlmError(
          "provider_unavailable",
          `LLM budget ${action} failed: ${error instanceof Error ? error.message : String(error)}`,
          { retryable: false },
        );
      }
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
    taskKind?: string,
  ): Promise<LlmCompletion> {
    const model = options.model ?? config.model;
    const maxTokens = options.maxTokens ?? 4096;
    if (config.budget) {
      const promptTokens = messages.reduce((sum, message) => sum + estimateTokens(message.content), 0);
      await config.budget.assertCanSpend(promptTokens, maxTokens);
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
        return await postOnce(body, options, taskKind);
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
      const completion = await complete(messages, options, extraBody, input.taskKind);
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
