import { describe, expect, it } from "vitest";
import { z } from "zod";
import { LlmBudget, estimateTokens } from "./budget";
import { createOpenAiCompatibleProvider, type FetchLike, type FetchResponseLike } from "./openai-compatible";
import { createLlmProvider, type LlmEnvLike } from "./config";
import { LlmError, type LlmMessage } from "./types";

interface FakeResponseInit {
  status?: number;
  body?: unknown;
  text?: string;
}

function response(init: FakeResponseInit = {}): FetchResponseLike {
  const status = init.status ?? 200;
  const raw = init.text ?? JSON.stringify(init.body ?? {});
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    text: async () => raw,
    json: async () => JSON.parse(raw),
  };
}

function fetchQueue(items: Array<FakeResponseInit | Error>): { fetchImpl: FetchLike; calls: Array<{ url: string; init?: RequestInit }> } {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  let index = 0;
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push({ url, init });
    const item = items[Math.min(index++, items.length - 1)]!;
    if (item instanceof Error) throw item;
    return response(item);
  };
  return { fetchImpl, calls };
}

const CHAT_OK = (content: string, prompt = 100, completion = 50) => ({
  body: {
    model: "deepseek-v4.1-flash",
    choices: [{ message: { content }, finish_reason: "stop" }],
    usage: { prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion },
  },
});

const MESSAGES: LlmMessage[] = [{ role: "user", content: "ping" }];

describe("LlmBudget", () => {
  it("оценивает токены по длине", () => {
    expect(estimateTokens("abcd")).toBe(1);
    expect(estimateTokens("a".repeat(41))).toBe(11);
    expect(estimateTokens("")).toBe(1);
  });

  it("считает стоимость и блокирует при исчерпании", () => {
    const budget = new LlmBudget({
      monthlyLimitUsd: 0.001,
      inputUsdPer1M: 1,
      outputUsdPer1M: 2,
    });
    expect(budget.costFor(1_000_000, 0)).toBe(1);
    budget.recordUsage(500, 0); // 0.0005
    expect(budget.spentUsd).toBeCloseTo(0.0005, 6);
    expect(() => budget.assertCanSpend(1_000_000, 0)).toThrow(LlmError);
    expect(() => budget.assertCanSpend(10, 10)).not.toThrow();
  });

  it("free-тариф = нулевая стоимость", () => {
    const budget = new LlmBudget({ monthlyLimitUsd: 10 });
    expect(budget.recordUsage(1_000_000, 1_000_000)).toBe(0);
  });
});

describe("openai-compatible provider", () => {
  const provider = (items: Array<FakeResponseInit | Error>, extra: Partial<Parameters<typeof createOpenAiCompatibleProvider>[0]> = {}) => {
    const { fetchImpl, calls } = fetchQueue(items);
    return {
      calls,
      provider: createOpenAiCompatibleProvider({
        baseUrl: "https://llm.example/v1/",
        model: "deepseek-v4.1-flash",
        apiKey: "test-key",
        fetchImpl,
        ...extra,
      }),
    };
  };

  it("complete: POST /chat/completions с моделью и usage", async () => {
    const { provider: llm, calls } = provider([CHAT_OK("pong")]);
    const result = await llm.complete(MESSAGES, { temperature: 0.1, maxTokens: 16 });
    expect(result.text).toBe("pong");
    expect(result.usage).toEqual({ promptTokens: 100, completionTokens: 50, totalTokens: 150 });
    expect(result.model).toBe("deepseek-v4.1-flash");
    expect(calls[0]!.url).toBe("https://llm.example/v1/chat/completions");
    const headers = calls[0]!.init!.headers as Record<string, string>;
    expect(headers.authorization).toBe("Bearer test-key");
    expect(headers["user-agent"]).toBe("seo-service/1.0");
    const body = JSON.parse(String(calls[0]!.init!.body)) as Record<string, unknown>;
    expect(body.model).toBe("deepseek-v4.1-flash");
    expect(body.temperature).toBe(0.1);
    expect(body.max_tokens).toBe(16);
    expect(body.stream).toBe(false);
  });

  it("listModels: GET /models", async () => {
    const { provider: llm, calls } = provider([
      { body: { data: [{ id: "deepseek-v4.1-flash", owned_by: "plusvibe", created: 1 }, { id: "" }] } },
    ]);
    const models = await llm.listModels();
    expect(models).toEqual([{ id: "deepseek-v4.1-flash", ownedBy: "plusvibe", created: 1 }]);
    expect(calls[0]!.url).toBe("https://llm.example/v1/models");
  });

  it("429 → retry, затем успех", async () => {
    const { provider: llm, calls } = provider([{ status: 429, text: "slow down" }, CHAT_OK("ok")]);
    const result = await llm.complete(MESSAGES);
    expect(result.text).toBe("ok");
    expect(calls).toHaveLength(2);
  });

  it("401 → unauthorized без retry", async () => {
    const { provider: llm, calls } = provider([{ status: 401, text: "bad key" }]);
    await expect(llm.complete(MESSAGES)).rejects.toMatchObject({ code: "unauthorized", retryable: false });
    expect(calls).toHaveLength(1);
  });

  it("сетевая ошибка → provider_unavailable после исчерпания retry", async () => {
    const { provider: llm, calls } = provider([new Error("ECONNRESET")]);
    await expect(llm.complete(MESSAGES)).rejects.toMatchObject({ code: "provider_unavailable" });
    expect(calls).toHaveLength(3); // 1 + maxRetries(2)
  });

  it("пустой контент → provider_unavailable", async () => {
    const { provider: llm } = provider([{ body: { choices: [{ message: { content: "" } }] } }]);
    await expect(llm.complete(MESSAGES)).rejects.toMatchObject({ code: "provider_unavailable" });
  });

  it("бюджет проверяется до запроса", async () => {
    const { provider: llm, calls } = provider([CHAT_OK("never")], {
      budget: new LlmBudget({ monthlyLimitUsd: 0, inputUsdPer1M: 1, outputUsdPer1M: 1 }),
    });
    await expect(llm.complete(MESSAGES)).rejects.toMatchObject({ code: "budget_exceeded" });
    expect(calls).toHaveLength(0);
  });

  it("structured: валидный JSON с фенсами", async () => {
    const schema = z.object({ title: z.string(), score: z.number() });
    const { provider: llm, calls } = provider([CHAT_OK('```json\n{"title":"ok","score":7}\n```')]);
    const result = await llm.completeStructured({
      taskKind: "client.audit_summary",
      messages: MESSAGES,
      schema,
      options: { maxTokens: 100 },
    });
    expect(result.value).toEqual({ title: "ok", score: 7 });
    expect(result.retries).toBe(0);
    const body = JSON.parse(String(calls[0]!.init!.body)) as Record<string, unknown>;
    expect(body.response_format).toBeUndefined(); // json_schema не включён
    const sent = body.messages as Array<{ role: string; content: string }>;
    expect(sent[0]!.role).toBe("system");
    expect(sent[0]!.content).toMatch(/JSON/);
  });

  it("structured: json_schema в response_format при поддержке", async () => {
    const schema = z.object({ ok: z.boolean() });
    const { provider: llm, calls } = provider([CHAT_OK('{"ok":true}')], { supportsJsonSchema: true });
    const result = await llm.completeStructured({
      taskKind: "client.check",
      messages: MESSAGES,
      schema,
      schemaName: "check",
    });
    expect(result.value).toEqual({ ok: true });
    const body = JSON.parse(String(calls[0]!.init!.body)) as {
      response_format?: { type: string; json_schema?: { name: string } };
    };
    expect(body.response_format?.type).toBe("json_schema");
    expect(body.response_format?.json_schema?.name).toBe("check");
  });

  it("structured: невалидный JSON → повтор с корректировкой", async () => {
    const schema = z.object({ n: z.number() });
    const { provider: llm, calls } = provider([CHAT_OK("не json"), CHAT_OK('{"n":3}')]);
    const result = await llm.completeStructured({
      taskKind: "client.check",
      messages: MESSAGES,
      schema,
      maxRetries: 2,
    });
    expect(result.value).toEqual({ n: 3 });
    expect(result.retries).toBe(1);
    expect(calls).toHaveLength(2);
    const retryBody = JSON.parse(String(calls[1]!.init!.body)) as {
      messages: Array<{ role: string; content: string }>;
    };
    expect(retryBody.messages.some((m) => m.role === "assistant")).toBe(true);
  });

  it("structured: схема нарушена после всех попыток → invalid_output", async () => {
    const schema = z.object({ n: z.number() });
    const { provider: llm } = provider([CHAT_OK('{"n":"строка"}')]);
    await expect(
      llm.completeStructured({ taskKind: "client.check", messages: MESSAGES, schema, maxRetries: 1 }),
    ).rejects.toMatchObject({ code: "invalid_output" });
  });
});

describe("createLlmProvider", () => {
  const env: LlmEnvLike = {
    LLM_BASE_URL: "https://plusvibe.example/v1",
    LLM_MODEL: "deepseek-v4-flash-0731:free",
    LLM_API_KEY: "key",
    LLM_TIMEOUT_MS: 1000,
    LLM_PRICE_INPUT_PER_1M: 0,
    LLM_PRICE_OUTPUT_PER_1M: 0,
    LLM_SUPPORTS_JSON_SCHEMA: false,
    LLM_MONTHLY_BUDGET_USD: 10,
    OPENCODE_GO_BASE_URL: "http://127.0.0.1:4096",
    OPENCODE_GO_MODEL: "opencode-go/default",
  };

  it("LLM_BASE_URL имеет приоритет над OpenCode Go", async () => {
    const { fetchImpl, calls } = fetchQueue([CHAT_OK("x")]);
    const llm = createLlmProvider(env, { fetchImpl });
    await llm.complete(MESSAGES);
    expect(calls[0]!.url).toBe("https://plusvibe.example/v1/chat/completions");
  });

  it("без LLM_BASE_URL → OpenCode Go", async () => {
    const { fetchImpl, calls } = fetchQueue([CHAT_OK("x")]);
    const llm = createLlmProvider({ ...env, LLM_BASE_URL: undefined }, { fetchImpl });
    await llm.complete(MESSAGES);
    expect(calls[0]!.url).toBe("http://127.0.0.1:4096/chat/completions");
  });
});
