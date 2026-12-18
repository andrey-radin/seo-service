import { describe, expect, it } from "vitest";
import { z } from "zod";
import { diffEval, runEval, type EvalCase, type EvalReport } from "./eval";
import { LlmError, type LlmProvider, type StructuredInput } from "./types";

/**
 * §27: механика eval-harness — проверки ожиданий, обработка ошибок провайдера и
 * дифф прогонов. Живая модель здесь не нужна: качество измеряет прогон с
 * ключом, а здесь закреплено поведение самого инструмента.
 */

const NOW = () => new Date("2026-11-21T00:00:00.000Z");
const SCHEMA = z.object({
  answer: z.string(),
  citations: z.array(z.object({ ref: z.string() })).default([]),
  insufficientData: z.boolean().optional(),
});

const CASES: readonly EvalCase<string>[] = [
  { id: "b-second", taskKind: "test", input: "два", expected: { mustContain: ["ок"] } },
  { id: "a-first", taskKind: "test", input: "один", expected: { mustContain: ["ок"] } },
  {
    id: "c-absent",
    taskKind: "test",
    input: "нет",
    expected: { insufficientData: true, citationsNonEmpty: false },
  },
];

function provider(answer: (input: string) => unknown): LlmProvider {
  return {
    name: "fake",
    listModels: async () => [],
    complete: async () => {
      throw new Error("unused");
    },
    completeStructured: async <T>(input: StructuredInput<T>) => {
      const value = answer(String(input.messages[0]?.content ?? ""));
      return {
        value: input.schema.parse(value),
        completion: {
          text: JSON.stringify(value),
          model: "fake-model",
          usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
          costUsd: 0,
          finishReason: "stop",
        },
        retries: 0,
      };
    },
  };
}

function run(impl: LlmProvider, cases: readonly EvalCase<string>[] = CASES): Promise<EvalReport> {
  return runEval({
    dataset: "unit",
    promptVersion: "v1",
    cases,
    provider: impl,
    build: (testCase) => ({
      schema: SCHEMA,
      schemaName: "answer",
      messages: [{ role: "user", content: testCase.input }],
    }),
    now: NOW,
  });
}

describe("runEval", () => {
  it("считает passRate и сортирует случаи по id", async () => {
    const report = await run(
      provider((input) =>
        input === "нет"
          ? { answer: "нет данных", citations: [], insufficientData: true }
          : { answer: "ок", citations: [{ ref: "x" }], insufficientData: false },
      ),
    );
    expect(report.cases.map((testCase) => testCase.id)).toEqual(["a-first", "b-second", "c-absent"]);
    expect(report.passed).toBe(3);
    expect(report.passRate).toBe(1);
    expect(report.model).toBe("fake-model");
  });

  it("объясняет, что именно не сошлось", async () => {
    const report = await run(provider(() => ({ answer: "плохо", citations: [] })));
    const first = report.cases.find((testCase) => testCase.id === "a-first");
    expect(first?.passed).toBe(false);
    expect(first?.failures).toContain("нет обязательного фрагмента: «ок»");
  });

  it("недостаток данных и пустые цитаты проверяются отдельно", async () => {
    const report = await run(
      provider(() => ({ answer: "есть", citations: [{ ref: "x" }], insufficientData: false })),
    );
    const absent = report.cases.find((testCase) => testCase.id === "c-absent");
    expect(absent?.failures).toEqual(
      expect.arrayContaining([
        "insufficientData=false, ожидалось true",
        "цитат 1, ожидалось ни одной",
      ]),
    );
  });

  it("ошибка провайдера — упавший случай с кодом, а не падение harness", async () => {
    const failing: LlmProvider = {
      ...provider(() => ({ answer: "ок" })),
      completeStructured: async () => {
        throw new LlmError("rate_limited", "too many requests");
      },
    };
    const report = await run(failing);
    expect(report.failed).toBe(3);
    expect(report.cases.every((testCase) => testCase.errorCode === "rate_limited")).toBe(true);
    expect(report.cases[0]?.failures.join(" ")).toContain("rate_limited");
  });

  it("ожидаемая ошибка считается успехом (негативный кейс)", async () => {
    const failing: LlmProvider = {
      ...provider(() => ({ answer: "ок" })),
      completeStructured: async () => {
        throw new LlmError("unauthorized", "no key");
      },
    };
    const cases: EvalCase<string>[] = [
      { id: "expected-error", taskKind: "test", input: "x", expected: { errorCode: "unauthorized" } },
    ];
    const report = await run(failing, cases);
    expect(report.passed).toBe(1);
  });

  it("пустой набор не даёт деления на ноль", async () => {
    const report = await run(provider(() => ({ answer: "ок" })), []);
    expect(report.passRate).toBe(0);
    expect(report.passed).toBe(0);
  });
});

describe("diffEval", () => {
  it("регрессия — было верно, стало неверно", async () => {
    const good = await run(
      provider((input) =>
        input === "нет"
          ? { answer: "нет данных", citations: [], insufficientData: true }
          : { answer: "ок", citations: [{ ref: "x" }] },
      ),
    );
    const bad = await run(provider(() => ({ answer: "плохо", citations: [] })));
    const diff = diffEval(good, bad);
    expect(diff.regressions).toEqual(expect.arrayContaining(["a-first", "b-second"]));
    expect(diff.improvements).toEqual([]);
    expect(diff.comparable).toBe(true);
  });

  it("улучшение и добавленные/удалённые случаи видны отдельно", async () => {
    const bad = await run(provider(() => ({ answer: "плохо", citations: [] })));
    const good = await run(
      provider((input) =>
        input === "нет"
          ? { answer: "нет данных", citations: [], insufficientData: true }
          : { answer: "ок", citations: [{ ref: "x" }] },
      ),
    );
    const diff = diffEval(bad, good);
    expect(diff.improvements).toEqual(expect.arrayContaining(["a-first", "b-second"]));
    expect(diff.regressions).toEqual([]);

    const extended = await run(
      provider(() => ({ answer: "ок", citations: [{ ref: "x" }] })),
      [...CASES, { id: "d-new", taskKind: "test", input: "новый", expected: {} }],
    );
    expect(diffEval(good, extended).added).toEqual(["d-new"]);
    expect(diffEval(extended, good).removed).toEqual(["d-new"]);
  });

  it("разные наборы или промпты — сравнение помечено несопоставимым", async () => {
    const base = await run(provider(() => ({ answer: "ок", citations: [] })));
    const diff = diffEval(base, { ...base, promptVersion: "v2" });
    expect(diff.comparable).toBe(false);
  });
});
