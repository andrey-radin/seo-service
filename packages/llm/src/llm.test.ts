import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  DurableLlmBudget,
  LlmBudget,
  type LlmBudgetGuard,
  type ProviderBudgetStore,
  estimateTokens,
} from "./budget";
import { createOpenAiCompatibleProvider, type FetchLike, type FetchResponseLike } from "./openai-compatible";
import { createLlmProvider, type LlmEnvLike } from "./config";
import { LlmError, type LlmMessage } from "./types";

interface FakeResponseInit {
  status?: number;
  body?: unknown;
  text?: string;
  json?: unknown;
}

function response(init: FakeResponseInit = {}): FetchResponseLike {
  const status = init.status ?? 200;
  const raw = init.text ?? JSON.stringify(init.body ?? {});
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    text: async () => raw,
    json: async () => ("json" in init ? init.json : JSON.parse(raw)),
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

type DurableBudgetTestOptions = Partial<
  Omit<ConstructorParameters<typeof DurableLlmBudget>[0], "store">
> & { store?: Partial<ProviderBudgetStore> };

function durableBudget(overrides: DurableBudgetTestOptions = {}) {
  const reserveCalls: Array<Parameters<ProviderBudgetStore["reserve"]>[0]> = [];
  const settleCalls: Array<Parameters<ProviderBudgetStore["settle"]>[0]> = [];
  const refundCalls: Array<Parameters<ProviderBudgetStore["refund"]>[0]> = [];
  const events: string[] = [];
  const store: ProviderBudgetStore = {
    reserve: async (input) => {
      reserveCalls.push(input);
      events.push("reserve");
      if (overrides.store?.reserve) return overrides.store.reserve(input);
      return {
        reservationId: `reservation-${reserveCalls.length}`,
        amountUsd: input.amountUsd,
        currency: "USD",
      };
    },
    settle: async (input) => {
      settleCalls.push(input);
      events.push("settle");
      if (overrides.store?.settle) return overrides.store.settle(input);
      return { amountUsd: input.actualAmountUsd, currency: "USD" };
    },
    refund: async (input) => {
      refundCalls.push(input);
      events.push("refund");
      await overrides.store?.refund?.(input);
    },
  };
  const budget = new DurableLlmBudget({
    store,
    context: overrides.context ?? (() => ({
      workspaceId: "workspace-1",
      runId: "run-1",
      provider: "llm_go",
      period: "monthly",
    })),
    inputUsdPer1M: overrides.inputUsdPer1M ?? 1,
    outputUsdPer1M: overrides.outputUsdPer1M ?? 2,
  });
  return { budget, reserveCalls, settleCalls, refundCalls, events };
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

describe("DurableLlmBudget", () => {
  it("резервирует максимум и списывает фактический usage", async () => {
    const harness = durableBudget({
      context: () => ({ workspaceId: "workspace-1", runId: "run-1", taskKind: "context-task" }),
    });
    const reservation = await harness.budget.reserve({
      model: "model-a",
      promptTokens: 1_000_000,
      maxOutputTokens: 500_000,
      taskKind: "explicit-task",
    });

    expect(reservation).toEqual({ reservationId: "reservation-1", amountUsd: 2, currency: "USD" });
    expect(harness.reserveCalls).toEqual([{
      workspaceId: "workspace-1",
      runId: "run-1",
      provider: "llm_go",
      period: "monthly",
      amountUsd: 2,
      model: "model-a",
      taskKind: "explicit-task",
      promptTokens: 1_000_000,
      maxOutputTokens: 500_000,
    }]);

    const usage = { promptTokens: 100, completionTokens: 50, totalTokens: 150 };
    await expect(harness.budget.settle(reservation, usage)).resolves.toBe(0.0002);
    expect(harness.settleCalls).toEqual([{
      workspaceId: "workspace-1",
      reservationId: "reservation-1",
      actualAmountUsd: 0.0002,
      usage,
    }]);
    expect(harness.events).toEqual(["reserve", "settle"]);
  });

  it("возвращает резерв при неудачной попытке", async () => {
    const harness = durableBudget({
      context: () => ({ workspaceId: "workspace-1", taskKind: "context-task" }),
    });
    const reservation = await harness.budget.reserve({
      model: "model-a",
      promptTokens: 10,
      maxOutputTokens: 20,
    });
    expect(harness.reserveCalls[0]?.taskKind).toBe("context-task");

    await harness.budget.refund(reservation, "provider failed");
    expect(harness.refundCalls).toEqual([{
      workspaceId: "workspace-1",
      reservationId: "reservation-1",
      reason: "provider failed",
    }]);
    expect(harness.events).toEqual(["reserve", "refund"]);
  });

  it("переводит отказ хранилища в budget_exceeded", async () => {
    for (const code of ["provider_budget_exceeded", "provider_budget_exhausted"]) {
      const harness = durableBudget({
        store: {
          reserve: async () => {
            throw Object.assign(new Error("provider limit reached"), { code });
          },
        },
      });
      await expect(harness.budget.reserve({
        model: "model-a",
        promptTokens: 1,
        maxOutputTokens: 1,
      })).rejects.toMatchObject({ code: "budget_exceeded", retryable: false });
      expect(harness.reserveCalls).toHaveLength(1);
    }
  });

  it("не обращается к хранилищу без workspace context", async () => {
    const harness = durableBudget({ context: () => ({ workspaceId: "" }) });
    await expect(harness.budget.reserve({
      model: "model-a",
      promptTokens: 1,
      maxOutputTokens: 1,
    })).rejects.toMatchObject({ code: "budget_exceeded" });
    expect(harness.reserveCalls).toHaveLength(0);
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

  it("complete: использует total_tokens для недостающего completion", async () => {
    const { provider: llm } = provider([{
      body: {
        choices: [{ message: { content: "pong" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 80, total_tokens: 120 },
      },
    }]);

    const result = await llm.complete(MESSAGES);
    expect(result.usage).toEqual({ promptTokens: 80, completionTokens: 40, totalTokens: 120 });
  });

  it("complete: сохраняет legacy usage без total_tokens", async () => {
    const { provider: llm } = provider([{
      body: {
        choices: [{ message: { content: "pong" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 80, completion_tokens: 40 },
      },
    }]);

    const result = await llm.complete(MESSAGES);
    expect(result.usage).toEqual({ promptTokens: 80, completionTokens: 40, totalTokens: 120 });
  });

  it("complete: выводит prompt из total_tokens и completion_tokens", async () => {
    const { provider: llm } = provider([{
      body: {
        choices: [{ message: { content: "pong" }, finish_reason: "stop" }],
        usage: { completion_tokens: 40, total_tokens: 120 },
      },
    }]);

    const result = await llm.complete(MESSAGES);
    expect(result.usage).toEqual({ promptTokens: 80, completionTokens: 40, totalTokens: 120 });
  });

  it("complete: увеличивает completion до границы total_tokens", async () => {
    const { provider: llm } = provider([{
      body: {
        choices: [{ message: { content: "pong" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 80, completion_tokens: 30, total_tokens: 120 },
      },
    }]);

    const result = await llm.complete(MESSAGES);
    expect(result.usage).toEqual({ promptTokens: 80, completionTokens: 40, totalTokens: 120 });
  });

  it.each([
    { name: "отрицательный prompt", usage: { prompt_tokens: -1, completion_tokens: 2, total_tokens: 1 } },
    { name: "дробный completion", usage: { prompt_tokens: 1, completion_tokens: 1.5, total_tokens: 2.5 } },
    { name: "бесконечный total", usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: Infinity } },
    { name: "NaN completion", usage: { prompt_tokens: 1, completion_tokens: NaN, total_tokens: 1 } },
    { name: "null prompt", usage: { prompt_tokens: null, completion_tokens: 2, total_tokens: 3 } },
    { name: "строковый prompt", usage: { prompt_tokens: "1", completion_tokens: 2, total_tokens: 3 } },
    { name: "total без prompt/completion", usage: { total_tokens: 100 } },
    { name: "total меньше prompt", usage: { prompt_tokens: 80, total_tokens: 40 } },
    { name: "total меньше суммы", usage: { prompt_tokens: 80, completion_tokens: 50, total_tokens: 120 } },
  ])("complete: отклоняет неоднозначный usage ($name)", async ({ usage }) => {
    const budget = new LlmBudget({ monthlyLimitUsd: 1, spentUsd: 0.5, inputUsdPer1M: 1, outputUsdPer1M: 2 });
    const { provider: llm, calls } = provider([{
      json: {
        choices: [{ message: { content: "pong" }, finish_reason: "stop" }],
        usage,
      },
    }], { budget, maxRetries: 2 });

    await expect(llm.complete(MESSAGES)).rejects.toMatchObject({
      code: "provider_unavailable",
      retryable: false,
      message: expect.stringContaining("usage"),
    });
    expect(calls).toHaveLength(1);
    expect(budget.spentUsd).toBe(0.5);
  });

  it("legacy budget: смешанные знаки usage не уменьшают spentUsd", async () => {
    const budget = new LlmBudget({ monthlyLimitUsd: 1, spentUsd: 0.5, inputUsdPer1M: 1, outputUsdPer1M: 2 });
    const { provider: llm } = provider([{
      body: {
        choices: [{ message: { content: "pong" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 80, completion_tokens: -80, total_tokens: 0 },
      },
    }], { budget, maxRetries: 0 });

    await expect(llm.complete(MESSAGES)).rejects.toMatchObject({ retryable: false });
    expect(budget.spentUsd).toBe(0.5);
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

  it("legacy budget списывает usage один раз после успеха", async () => {
    const budget = new LlmBudget({ monthlyLimitUsd: 1, inputUsdPer1M: 1, outputUsdPer1M: 2 });
    const { provider: llm } = provider([CHAT_OK("pong")], { budget });
    const result = await llm.complete(MESSAGES);
    expect(result.costUsd).toBe(0.0002);
    expect(budget.spentUsd).toBe(0.0002);
  });

  it("async budget guard ждёт разрешения перед HTTP", async () => {
    let release!: () => void;
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => { markStarted = resolve; });
    const guard = new Promise<void>((resolve) => { release = resolve; });
    const events: string[] = [];
    const budget: LlmBudgetGuard = {
      assertCanSpend: () => {
        events.push("assert");
        markStarted();
        return guard;
      },
      recordUsage: async () => {
        events.push("record");
        return 0.25;
      },
    };
    const { provider: llm, calls } = provider([CHAT_OK("pong")], { budget });
    const pending = llm.complete(MESSAGES);

    await started;
    expect(calls).toHaveLength(0);
    expect(events).toEqual(["assert"]);

    release();
    const result = await pending;
    expect(result.costUsd).toBe(0.25);
    expect(events).toEqual(["assert", "record"]);
  });

  it("async budget guard не отправляет HTTP при отклонении", async () => {
    let reject!: (reason: Error) => void;
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => { markStarted = resolve; });
    const guard = new Promise<void>((_resolve, rejectPromise) => { reject = rejectPromise; });
    const budget: LlmBudgetGuard = {
      assertCanSpend: () => {
        markStarted();
        return guard;
      },
      recordUsage: async () => 0,
    };
    const { provider: llm, calls } = provider([CHAT_OK("never")], { budget });

    const pending = llm.complete(MESSAGES);
    await started;
    reject(new LlmError("budget_exceeded", "guard rejected"));

    await expect(pending).rejects.toMatchObject({ code: "budget_exceeded", retryable: false });
    expect(calls).toHaveLength(0);
  });

  it("durable budget: reserve перед запросом и settle после успеха", async () => {
    const harness = durableBudget();
    const { provider: llm, calls } = provider([CHAT_OK("pong")], {
      budget: harness.budget,
      maxRetries: 0,
    });
    const result = await llm.complete(MESSAGES);

    expect(calls).toHaveLength(1);
    expect(result.costUsd).toBe(0.0002);
    expect(harness.events).toEqual(["reserve", "settle"]);
    expect(harness.reserveCalls).toHaveLength(1);
    expect(harness.reserveCalls[0]).toMatchObject({
      workspaceId: "workspace-1",
      runId: "run-1",
      model: "deepseek-v4.1-flash",
      promptTokens: 1,
      maxOutputTokens: 4096,
      amountUsd: 0.008193,
    });
    expect(harness.settleCalls).toEqual([{
      workspaceId: "workspace-1",
      reservationId: "reservation-1",
      actualAmountUsd: 0.0002,
      usage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 },
    }]);
    expect(harness.refundCalls).toHaveLength(0);
  });

  it.each([
    {
      name: "input",
      finishReason: "stop",
      usage: {
        prompt_tokens: 120,
        completion_tokens: 0,
        total_tokens: 120,
        prompt_tokens_details: { cached_tokens: 120 },
      },
      expectedUsage: { promptTokens: 120, completionTokens: 0, totalTokens: 120 },
      expectedCost: 0.00012,
      expectedMessage: "LLM returned empty content",
    },
    {
      name: "output при length",
      finishReason: "length",
      usage: { prompt_tokens: 80, completion_tokens: 40, total_tokens: 120 },
      expectedUsage: { promptTokens: 80, completionTokens: 40, totalTokens: 120 },
      expectedCost: 0.00016,
      expectedMessage: "LLM returned empty content (finish_reason=length)",
    },
    {
      name: "total при нулевых prompt/completion",
      finishReason: "stop",
      usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 100 },
      expectedUsage: { promptTokens: 0, completionTokens: 100, totalTokens: 100 },
      expectedCost: 0.0002,
      expectedMessage: "LLM returned empty content",
    },
    {
      name: "total без completion",
      finishReason: "length",
      usage: { prompt_tokens: 80, total_tokens: 120 },
      expectedUsage: { promptTokens: 80, completionTokens: 40, totalTokens: 120 },
      expectedCost: 0.00016,
      expectedMessage: "LLM returned empty content (finish_reason=length)",
    },
  ])("durable budget: пустой контент с оплаченным $name usage списывается перед ошибкой", async ({
    finishReason,
    usage,
    expectedUsage,
    expectedCost,
    expectedMessage,
  }) => {
    const harness = durableBudget();
    const { provider: llm, calls } = provider([{
      body: { choices: [{ message: { content: "" }, finish_reason: finishReason }], usage },
    }], { budget: harness.budget, maxRetries: 2 });

    await expect(llm.complete(MESSAGES)).rejects.toMatchObject({
      code: "provider_unavailable",
      retryable: false,
      message: expect.stringContaining(expectedMessage),
    });
    expect(calls).toHaveLength(1);
    expect(harness.events).toEqual(["reserve", "settle"]);
    expect(harness.settleCalls).toEqual([{
      workspaceId: "workspace-1",
      reservationId: "reservation-1",
      actualAmountUsd: expectedCost,
      usage: expectedUsage,
    }]);
    expect(harness.refundCalls).toHaveLength(0);
  });

  it.each([
    {
      name: "нулевым",
      usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
    },
    { name: "отсутствующим", usage: undefined },
  ])("durable budget: пустой контент с $name usage возвращает резерв", async ({ usage }) => {
    const harness = durableBudget();
    const { provider: llm, calls } = provider([{
      body: { choices: [{ message: { content: "" }, finish_reason: "stop" }], usage },
    }], { budget: harness.budget, maxRetries: 0 });

    await expect(llm.complete(MESSAGES)).rejects.toMatchObject({
      code: "provider_unavailable",
      retryable: false,
    });
    expect(calls).toHaveLength(1);
    expect(harness.events).toEqual(["reserve", "refund"]);
    expect(harness.refundCalls).toEqual([{
      workspaceId: "workspace-1",
      reservationId: "reservation-1",
      reason: "llm_attempt_failed:provider_unavailable",
    }]);
    expect(harness.settleCalls).toHaveLength(0);
  });

  it("legacy budget списывает оплаченный usage пустого ответа", async () => {
    const budget = new LlmBudget({ monthlyLimitUsd: 1, inputUsdPer1M: 1, outputUsdPer1M: 2 });
    const { provider: llm } = provider([{
      body: {
        choices: [{ message: { content: "" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
      },
    }], { budget, maxRetries: 0 });

    await expect(llm.complete(MESSAGES)).rejects.toMatchObject({
      code: "provider_unavailable",
      retryable: false,
    });
    expect(budget.spentUsd).toBe(0.0002);
  });

  it.each([
    { name: "null", rejection: null },
    { name: "undefined", rejection: undefined },
  ])("legacy budget: отказ recordUsage через $name терминален без retry", async ({ rejection }) => {
    let recordUsageCalls = 0;
    const budget: LlmBudgetGuard = {
      assertCanSpend: async () => {},
      recordUsage: async () => {
        recordUsageCalls += 1;
        throw rejection;
      },
    };
    const { provider: llm, calls } = provider([CHAT_OK("pong")], { budget, maxRetries: 2 });

    await expect(llm.complete(MESSAGES)).rejects.toMatchObject({
      code: "provider_unavailable",
      retryable: false,
      message: expect.stringContaining("usage accounting failed"),
    });
    expect(calls).toHaveLength(1);
    expect(recordUsageCalls).toBe(1);
  });

  it("durable budget: непустой length сохраняет текст и списывает usage", async () => {
    const harness = durableBudget();
    const { provider: llm } = provider([{
      body: {
        choices: [{ message: { content: "partial" }, finish_reason: "length" }],
        usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
      },
    }], { budget: harness.budget, maxRetries: 0 });

    const result = await llm.complete(MESSAGES);
    expect(result.text).toBe("partial");
    expect(result.finishReason).toBe("length");
    expect(result.costUsd).toBe(0.0002);
    expect(harness.events).toEqual(["reserve", "settle"]);
    expect(harness.refundCalls).toHaveLength(0);
  });

  it("durable budget: сбой settle оплаченного пустого ответа не refund и не retry", async () => {
    const harness = durableBudget({
      store: { settle: async () => { throw new Error("ledger unavailable"); } },
    });
    const { provider: llm, calls } = provider([{
      body: {
        choices: [{ message: { content: "" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
      },
    }], { budget: harness.budget, maxRetries: 2 });

    await expect(llm.complete(MESSAGES)).rejects.toMatchObject({
      code: "provider_unavailable",
      retryable: false,
      message: expect.stringContaining("settlement failed"),
    });
    expect(calls).toHaveLength(1);
    expect(harness.events).toEqual(["reserve", "settle"]);
    expect(harness.refundCalls).toHaveLength(0);
  });

  it("durable budget: сетевая ошибка возвращает резерв без списания", async () => {
    const harness = durableBudget();
    const { provider: llm, calls } = provider([new Error("ECONNRESET")], {
      budget: harness.budget,
      maxRetries: 0,
    });

    await expect(llm.complete(MESSAGES)).rejects.toMatchObject({ code: "provider_unavailable" });
    expect(calls).toHaveLength(1);
    expect(harness.events).toEqual(["reserve", "refund"]);
    expect(harness.refundCalls[0]?.reason).toBe("llm_attempt_failed:provider_unavailable");
    expect(harness.settleCalls).toHaveLength(0);
  });

  it("durable budget: неоднозначный usage не возвращает резерв и не повторяется", async () => {
    const harness = durableBudget();
    const { provider: llm, calls } = provider([{
      body: {
        choices: [{ message: { content: "" }, finish_reason: "length" }],
        usage: { prompt_tokens: 80, completion_tokens: 50, total_tokens: 120 },
      },
    }], { budget: harness.budget, maxRetries: 2 });

    await expect(llm.complete(MESSAGES)).rejects.toMatchObject({
      code: "provider_unavailable",
      retryable: false,
      message: expect.stringContaining("usage"),
    });
    expect(calls).toHaveLength(1);
    expect(harness.events).toEqual(["reserve"]);
    expect(harness.refundCalls).toHaveLength(0);
    expect(harness.settleCalls).toHaveLength(0);
  });

  it("durable budget: HTTP 200 с невалидным JSON возвращает резерв без списания", async () => {
    const harness = durableBudget();
    const { provider: llm, calls } = provider([{ status: 200, text: "{not-json" }], {
      budget: harness.budget,
      maxRetries: 0,
    });

    await expect(llm.complete(MESSAGES)).rejects.toMatchObject({
      code: "provider_unavailable",
      retryable: true,
    });
    expect(calls).toHaveLength(1);
    expect(harness.events).toEqual(["reserve", "refund"]);
    expect(harness.refundCalls).toEqual([{
      workspaceId: "workspace-1",
      reservationId: "reservation-1",
      reason: "llm_attempt_failed:provider_unavailable",
    }]);
    expect(harness.settleCalls).toHaveLength(0);
  });

  it("durable budget: отказ reserve не отправляет HTTP-запрос", async () => {
    const harness = durableBudget({
      store: {
        reserve: async () => {
          throw Object.assign(new Error("provider limit reached"), { code: "provider_budget_exhausted" });
        },
      },
    });
    const { provider: llm, calls } = provider([CHAT_OK("never")], {
      budget: harness.budget,
      maxRetries: 2,
    });

    await expect(llm.complete(MESSAGES)).rejects.toMatchObject({
      code: "budget_exceeded",
      retryable: false,
    });
    expect(calls).toHaveLength(0);
    expect(harness.events).toEqual(["reserve"]);
    expect(harness.refundCalls).toHaveLength(0);
  });

  it("durable budget: неизвестный исход reserve терминален и не повторяется", async () => {
    const harness = durableBudget({
      store: {
        reserve: async () => {
          throw new Error("connection lost after commit");
        },
      },
    });
    const { provider: llm, calls } = provider([CHAT_OK("never")], {
      budget: harness.budget,
      maxRetries: 2,
    });

    await expect(llm.complete(MESSAGES)).rejects.toMatchObject({
      code: "provider_unavailable",
      retryable: false,
      message: expect.stringContaining("reservation failed"),
    });
    expect(calls).toHaveLength(0);
    expect(harness.reserveCalls).toHaveLength(1);
    expect(harness.events).toEqual(["reserve"]);
    expect(harness.refundCalls).toHaveLength(0);
    expect(harness.settleCalls).toHaveLength(0);
  });

  it("durable budget: неизвестный исход reserve произвольного guard терминален", async () => {
    let reserveCalls = 0;
    const budget: LlmBudgetGuard = {
      assertCanSpend: async () => {},
      reserve: async () => {
        reserveCalls += 1;
        throw new Error("connection lost after commit");
      },
      settle: async () => 0,
      refund: async () => {},
    };
    const { provider: llm, calls } = provider([CHAT_OK("never")], { budget, maxRetries: 2 });

    await expect(llm.complete(MESSAGES)).rejects.toMatchObject({
      code: "provider_unavailable",
      retryable: false,
      message: expect.stringContaining("reservation failed"),
    });
    expect(calls).toHaveLength(0);
    expect(reserveCalls).toBe(1);
  });

  it("durable budget: retryable LlmError от reserve не повторяет оплату", async () => {
    let reserveCalls = 0;
    let settleCalls = 0;
    let refundCalls = 0;
    const budget: LlmBudgetGuard = {
      assertCanSpend: async () => {},
      reserve: async () => {
        reserveCalls += 1;
        throw new LlmError("provider_unavailable", "reserve outcome unknown", { retryable: true });
      },
      settle: async () => {
        settleCalls += 1;
        return 0;
      },
      refund: async () => { refundCalls += 1; },
    };
    const { provider: llm, calls } = provider([CHAT_OK("never")], { budget, maxRetries: 2 });

    await expect(llm.complete(MESSAGES)).rejects.toMatchObject({
      code: "provider_unavailable",
      retryable: false,
      message: expect.stringContaining("reservation failed"),
    });
    expect(reserveCalls).toBe(1);
    expect(calls).toHaveLength(0);
    expect(settleCalls).toBe(0);
    expect(refundCalls).toBe(0);
  });

  it("durable budget: terminal LlmError budget_exceeded от reserve сохраняется", async () => {
    let reserveCalls = 0;
    const failure = new LlmError("budget_exceeded", "provider budget exhausted", { retryable: false });
    const budget: LlmBudgetGuard = {
      assertCanSpend: async () => {},
      reserve: async () => {
        reserveCalls += 1;
        throw failure;
      },
      settle: async () => 0,
      refund: async () => {},
    };
    const { provider: llm, calls } = provider([CHAT_OK("never")], { budget, maxRetries: 2 });

    await expect(llm.complete(MESSAGES)).rejects.toBe(failure);
    expect(reserveCalls).toBe(1);
    expect(calls).toHaveLength(0);
  });

  it("durable budget: retry получает новый reserve, failed attempt refund", async () => {
    const harness = durableBudget();
    const { provider: llm, calls } = provider([
      { status: 429, text: "slow down" },
      CHAT_OK("pong"),
    ], { budget: harness.budget, maxRetries: 1 });

    const result = await llm.complete(MESSAGES);
    expect(result.text).toBe("pong");
    expect(calls).toHaveLength(2);
    expect(harness.events).toEqual(["reserve", "refund", "reserve", "settle"]);
    expect(harness.refundCalls).toEqual([{
      workspaceId: "workspace-1",
      reservationId: "reservation-1",
      reason: "llm_attempt_failed:rate_limited",
    }]);
    expect(harness.settleCalls[0]?.reservationId).toBe("reservation-2");
  });

  it.each([
    { name: "null", rejection: null },
    { name: "undefined", rejection: undefined },
  ])("durable budget: отказ settle через $name терминален без refund и retry", async ({ rejection }) => {
    const harness = durableBudget({
      store: { settle: async () => { throw rejection; } },
    });
    const { provider: llm, calls } = provider([CHAT_OK("pong")], {
      budget: harness.budget,
      maxRetries: 2,
    });

    await expect(llm.complete(MESSAGES)).rejects.toMatchObject({
      code: "provider_unavailable",
      retryable: false,
      message: expect.stringContaining("settlement failed"),
    });
    expect(calls).toHaveLength(1);
    expect(harness.reserveCalls).toHaveLength(1);
    expect(harness.settleCalls).toHaveLength(1);
    expect(harness.events).toEqual(["reserve", "settle"]);
    expect(harness.refundCalls).toHaveLength(0);
  });

  it("durable budget: не retry после неоднозначной ошибки settle", async () => {
    const harness = durableBudget({
      store: { settle: async () => { throw new Error("ledger unavailable"); } },
    });
    const { provider: llm, calls } = provider([CHAT_OK("pong")], {
      budget: harness.budget,
      maxRetries: 2,
    });

    await expect(llm.complete(MESSAGES)).rejects.toMatchObject({
      code: "provider_unavailable",
      retryable: false,
      message: expect.stringContaining("settlement failed"),
    });
    expect(calls).toHaveLength(1);
    expect(harness.events).toEqual(["reserve", "settle"]);
    expect(harness.refundCalls).toHaveLength(0);
  });

  it("durable budget: ошибка refund не запускает повторную оплату", async () => {
    const harness = durableBudget({
      store: { refund: async () => { throw new Error("refund unavailable"); } },
    });
    const { provider: llm, calls } = provider([{ status: 429, text: "slow down" }], {
      budget: harness.budget,
      maxRetries: 2,
    });

    await expect(llm.complete(MESSAGES)).rejects.toMatchObject({
      code: "provider_unavailable",
      retryable: false,
      message: expect.stringContaining("refund failed"),
    });
    expect(calls).toHaveLength(1);
    expect(harness.events).toEqual(["reserve", "refund"]);
    expect(harness.settleCalls).toHaveLength(0);
  });

  it("durable budget: structured taskKind попадает в reserve", async () => {
    const harness = durableBudget();
    const { provider: llm } = provider([CHAT_OK('{"ok":true}')], {
      budget: harness.budget,
      maxRetries: 0,
    });
    await llm.completeStructured({
      taskKind: "client.check",
      messages: MESSAGES,
      schema: z.object({ ok: z.boolean() }),
    });
    expect(harness.reserveCalls[0]?.taskKind).toBe("client.check");
  });

  it("durable budget: отсутствующий prompt usage заменяется оценкой", async () => {
    const harness = durableBudget();
    const { provider: llm } = provider([{
      body: {
        model: "deepseek-v4.1-flash",
        choices: [{ message: { content: "pong" }, finish_reason: "stop" }],
      },
    }], { budget: harness.budget, maxRetries: 0 });
    const result = await llm.complete(MESSAGES);
    expect(result.usage).toEqual({ promptTokens: 1, completionTokens: 1, totalTokens: 2 });
    expect(harness.settleCalls[0]?.actualAmountUsd).toBe(0.000003);
  });

  it("durable budget: structured parse errors сохраняют списание каждой оплаченной попытки", async () => {
    const harness = durableBudget();
    const { provider: llm, calls } = provider([
      CHAT_OK("не json", 100, 50),
      CHAT_OK('{"n":"строка"}', 200, 100),
    ], { budget: harness.budget, maxRetries: 0 });

    await expect(llm.completeStructured({
      taskKind: "client.check",
      messages: MESSAGES,
      schema: z.object({ n: z.number() }),
      maxRetries: 1,
    })).rejects.toMatchObject({ code: "invalid_output" });
    expect(calls).toHaveLength(2);
    expect(harness.events).toEqual(["reserve", "settle", "reserve", "settle"]);
    expect(harness.settleCalls.map((call) => call.actualAmountUsd)).toEqual([0.0002, 0.0004]);
    expect(harness.refundCalls).toHaveLength(0);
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

  it("принимает durable budget через общий provider factory", async () => {
    const harness = durableBudget();
    const { fetchImpl } = fetchQueue([CHAT_OK("x")]);
    const llm = createLlmProvider(env, { fetchImpl, budget: harness.budget });
    await llm.complete(MESSAGES);
    expect(harness.events).toEqual(["reserve", "settle"]);
  });
});
