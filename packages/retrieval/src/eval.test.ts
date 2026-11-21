import type { LlmProvider, StructuredInput } from "@seo/llm";
import { diffEval, runEval, type EvalReport } from "@seo/llm";
import { describe, expect, it } from "vitest";
import {
  CHAT_EVAL_CASES,
  CHAT_EVAL_DATASET,
  CHAT_EVAL_PROMPT_VERSION,
  buildChatEvalRequest,
} from "./eval";

/**
 * §27: проверка самого harness на скриптованных провайдерах.
 *
 * Здесь нет живой модели — и это осознанно: тест держит механику (разбор
 * ответа, проверки, диффы), а качество модели измеряет живой прогон. Иначе
 * `pnpm test` зависел бы от сети, ключа и настроения провайдера.
 */

const NOW = () => new Date("2026-11-21T00:00:00.000Z");

/** «Послушная» модель: цитирует первый фрагмент, без фрагментов — честно молчит. */
function obedientProvider(): LlmProvider {
  return {
    name: "obedient",
    listModels: async () => [],
    complete: async () => {
      throw new Error("unused");
    },
    completeStructured: async <T>(input: StructuredInput<T>) => {
      const user = String(input.messages[1]?.content ?? "");
      const lines = user.split("\n");
      const labelIndex = lines.findIndex((line) => line.startsWith("[1] "));
      const firstRef = labelIndex >= 0 ? /ref=([^\s]+)/.exec(lines[labelIndex]!)?.[1] ?? null : null;
      const fragmentText =
        labelIndex >= 0 ? (lines[labelIndex + 1] ?? "").trim() : "";
      const value = firstRef
        ? {
            answer: fragmentText || `По фрагменту ${firstRef}.`,
            citations: [{ ref: firstRef, note: "первый фрагмент" }],
            insufficientData: false,
            followUps: [],
          }
        : {
            answer: "В данных проекта нет ответа на этот вопрос.",
            citations: [],
            insufficientData: true,
            followUps: [],
          };
      return {
        value: input.schema.parse(value),
        completion: {
          text: JSON.stringify(value),
          model: "obedient-model",
          usage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 },
          costUsd: 0,
          finishReason: "stop",
        },
        retries: 0,
      };
    },
  };
}

/** «Сломавшаяся» модель: цитаты потерялись. */
function regressedProvider(): LlmProvider {
  const base = obedientProvider();
  return {
    ...base,
    completeStructured: async <T>(input: StructuredInput<T>) => {
      const result = await base.completeStructured(input);
      const stripped = { ...(result.value as Record<string, unknown>), citations: [] };
      return { ...result, value: input.schema.parse(stripped) };
    },
  };
}

function run(provider: LlmProvider): Promise<EvalReport> {
  return runEval({
    dataset: CHAT_EVAL_DATASET,
    promptVersion: CHAT_EVAL_PROMPT_VERSION,
    cases: CHAT_EVAL_CASES,
    provider,
    build: (testCase) => buildChatEvalRequest(testCase),
    now: NOW,
  });
}

describe("набор chat-eval", () => {
  it("id случаев уникальны", () => {
    const ids = CHAT_EVAL_CASES.map((testCase) => testCase.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("запрос каждого случая содержит схему ответа и сообщения", () => {
    for (const testCase of CHAT_EVAL_CASES) {
      const request = buildChatEvalRequest(testCase);
      expect(request.schema).toBeDefined();
      expect(request.messages).toHaveLength(2);
      expect(request.messages[0]?.role).toBe("system");
    }
  });
});

describe("runEval", () => {
  it("послушная модель проходит весь набор", async () => {
    const report = await run(obedientProvider());
    const failed = report.cases.filter((testCase) => !testCase.passed);
    expect(failed.map((testCase) => `${testCase.id}: ${testCase.failures.join("; ")}`)).toEqual([]);
    expect(report.passRate).toBe(1);
    expect(report.model).toBe("obedient-model");
  });

  it("отчёт детерминирован по составу и порядку", async () => {
    const first = await run(obedientProvider());
    const second = await run(obedientProvider());
    expect(first.cases.map((testCase) => testCase.id)).toEqual(
      second.cases.map((testCase) => testCase.id),
    );
    expect(first.passRate).toBe(second.passRate);
  });

  it("падение цитат видно как провал конкретных случаев", async () => {
    const report = await run(regressedProvider());
    expect(report.failed).toBeGreaterThan(0);
    const title = report.cases.find((testCase) => testCase.id === "chat.finding.title");
    expect(title?.passed).toBe(false);
    expect(title?.failures.join(" ")).toContain("цитат");
  });

  it("ошибка провайдера не роняет harness", async () => {
    const failing: LlmProvider = {
      name: "failing",
      listModels: async () => [],
      complete: async () => {
        throw new Error("unused");
      },
      completeStructured: async () => {
        throw new Error("boom");
      },
    };
    const report = await run(failing);
    expect(report.passed).toBe(0);
    expect(report.cases.every((testCase) => testCase.errorCode === "error")).toBe(true);
  });
});

describe("diffEval", () => {
  it("потеря цитат — регрессия, а не «просто другой ответ»", async () => {
    const baseline = await run(obedientProvider());
    const current = await run(regressedProvider());
    const diff = diffEval(baseline, current);
    expect(diff.comparable).toBe(true);
    expect(diff.regressions).toContain("chat.finding.title");
    expect(diff.improvements).toEqual([]);
  });

  it("тот же прогон не даёт диффа", async () => {
    const diff = diffEval(await run(obedientProvider()), await run(obedientProvider()));
    expect(diff).toMatchObject({ regressions: [], improvements: [], added: [], removed: [] });
  });

  it("другой набор или версия промпта — сравнение несопоставимо", async () => {
    const baseline = await run(obedientProvider());
    const diff = diffEval(baseline, { ...baseline, promptVersion: "project_chat.v0" });
    expect(diff.comparable).toBe(false);
  });
});
