import type { ZodType } from "zod";
import type { LlmCompletion, LlmMessage, LlmProvider } from "./types";

/**
 * §27: LLM eval-harness.
 *
 * Смена промпта или модели не должна «незаметно улучшать» ответы. Набор
 * размеченных случаев (интент, рубрики, интерпретация, извлечение) прогоняется
 * через провайдер, ответ проверяется **детерминированными** правилами, а
 * результат сравнивается с базовым прогоном: что было верно и перестало —
 * регрессия.
 *
 * Harness не оценивает «красоту» текста и не зовёт вторую модель-судью: это
 * дало бы нестабильные оценки и лишние расходы. Проверяются факты, которые
 * можно проверить кодом: наличие/отсутствие утверждений, набор цитат,
 * флаг недостатка данных, соответствие Zod-схеме.
 */

/** Что именно проверяем у ответа. Все условия — конъюнкция. */
export interface EvalExpectation {
  /** Все подстроки должны встречаться в ответе (без учёта регистра). */
  mustContain?: readonly string[];
  /** Ни одна из подстрок не должна встречаться. */
  mustNotContain?: readonly string[];
  /** Ожидаемый флаг «данных не хватает». */
  insufficientData?: boolean;
  /**
   * Ожидаемый набор цитат (как множество, порядок не важен). Задаётся, когда
   * важно именно «сослался на этот источник»; для случаев, где допустимо
   * несколько фрагментов, используйте `citationsNonEmpty`.
   */
  citations?: readonly string[];
  /** Были ли цитаты вообще: `true` — ответ обязан ссылаться хоть на что-то. */
  citationsNonEmpty?: boolean;
  /** Ожидаемый текст ошибки: случай должен упасть именно так. */
  errorCode?: string;
}

export interface EvalCase<TInput = unknown> {
  id: string;
  /** Тип задачи: `intent`, `rubric`, `interpretation`, `extraction`, … */
  taskKind: string;
  input: TInput;
  expected: EvalExpectation;
}

/** Готовый к вызову провайдера запрос для одного случая. */
export interface EvalRequest<T> {
  schema: ZodType<T>;
  schemaName: string;
  messages: LlmMessage[];
  options?: { temperature?: number; maxTokens?: number; timeoutMs?: number };
}

export interface EvalCaseResult {
  id: string;
  taskKind: string;
  passed: boolean;
  /** Причины падения: понятные строки, а не «assertion failed». */
  failures: string[];
  /** Текст ответа (усечён) — для разбора, без секретов. */
  answer: string | null;
  citations: string[];
  insufficientData: boolean | null;
  model: string | null;
  usage: LlmCompletion["usage"] | null;
  errorCode: string | null;
}

export interface EvalReport {
  /** Идентификатор набора: по нему сравниваются прогоны. */
  dataset: string;
  promptVersion: string;
  model: string | null;
  startedAt: string;
  finishedAt: string;
  cases: EvalCaseResult[];
  passed: number;
  failed: number;
  /** Доля успешных, 0..1 с точностью до 4 знаков. */
  passRate: number;
}

export interface EvalDiff {
  dataset: string;
  /** Было верно, стало неверно — блокирующая находка. */
  regressions: string[];
  /** Было неверно, стало верно. */
  improvements: string[];
  /** Появились новые случаи. */
  added: string[];
  /** Исчезли из набора. */
  removed: string[];
  /** Случаи, которых нет в одном из прогонов, в регрессии не считаются. */
  comparable: boolean;
}

/** Приводит значение ответа к тексту и набору цитат для проверок. */
function normalizeAnswer(value: unknown): { text: string; citations: string[]; insufficientData: boolean | null } {
  if (typeof value === "string") {
    return { text: value, citations: [], insufficientData: null };
  }
  if (value === null || typeof value !== "object") {
    return { text: "", citations: [], insufficientData: null };
  }
  const record = value as Record<string, unknown>;
  const answer = typeof record.answer === "string" ? record.answer : "";
  const citations = Array.isArray(record.citations)
    ? record.citations
        .map((citation) =>
          citation && typeof citation === "object" && "ref" in citation
            ? String((citation as { ref: unknown }).ref)
            : "",
        )
        .filter(Boolean)
    : [];
  const insufficientData =
    typeof record.insufficientData === "boolean" ? record.insufficientData : null;
  // Для случаев без поля `answer` сравниваем весь JSON: проверки подстрок
  // должны работать и на рубриках, где ответ — структура.
  const text = answer || JSON.stringify(value);
  return { text, citations, insufficientData };
}

function checkExpectation(
  expected: EvalExpectation,
  actual: { text: string; citations: string[]; insufficientData: boolean | null },
): string[] {
  const failures: string[] = [];
  const haystack = actual.text.toLowerCase();

  for (const needle of expected.mustContain ?? []) {
    if (!haystack.includes(needle.toLowerCase())) {
      failures.push(`нет обязательного фрагмента: «${needle}»`);
    }
  }
  for (const needle of expected.mustNotContain ?? []) {
    if (haystack.includes(needle.toLowerCase())) {
      failures.push(`присутствует запрещённый фрагмент: «${needle}»`);
    }
  }
  if (expected.insufficientData !== undefined && actual.insufficientData !== expected.insufficientData) {
    failures.push(
      `insufficientData=${String(actual.insufficientData)}, ожидалось ${String(expected.insufficientData)}`,
    );
  }
  if (expected.citations !== undefined) {
    const want = [...expected.citations].sort();
    const got = [...new Set(actual.citations)].sort();
    if (JSON.stringify(want) !== JSON.stringify(got)) {
      failures.push(`цитаты [${got.join(", ")}], ожидались [${want.join(", ")}]`);
    }
  }
  if (expected.citationsNonEmpty !== undefined && (actual.citations.length > 0) !== expected.citationsNonEmpty) {
    failures.push(
      `цитат ${actual.citations.length}, ожидалось ${expected.citationsNonEmpty ? "хотя бы одна" : "ни одной"}`,
    );
  }
  return failures;
}

export interface RunEvalOptions<TInput, T> {
  dataset: string;
  promptVersion: string;
  cases: readonly EvalCase<TInput>[];
  provider: LlmProvider;
  /** Строит запрос для случая: сообщения + схема ответа. */
  build: (testCase: EvalCase<TInput>) => EvalRequest<T>;
  /** Часы: подменяются в тестах. */
  now?: () => Date;
}

/**
 * Прогон набора. Ошибка провайдера — не падение harness: случай помечается
 * упавшим с кодом ошибки, чтобы диффы оставались сравнимыми.
 */
export async function runEval<TInput, T>(options: RunEvalOptions<TInput, T>): Promise<EvalReport> {
  const now = options.now ?? (() => new Date());
  const startedAt = now().toISOString();
  const cases: EvalCaseResult[] = [];
  let model: string | null = null;

  for (const testCase of [...options.cases].sort((left, right) => left.id.localeCompare(right.id))) {
    const request = options.build(testCase);
    try {
      const result = await options.provider.completeStructured({
        taskKind: testCase.taskKind,
        schemaName: request.schemaName,
        schema: request.schema,
        messages: request.messages,
        options: request.options,
      });
      model = result.completion.model;
      const normalized = normalizeAnswer(result.value);
      const failures = checkExpectation(testCase.expected, normalized);
      cases.push({
        id: testCase.id,
        taskKind: testCase.taskKind,
        passed: failures.length === 0,
        failures,
        answer: normalized.text.slice(0, 400),
        citations: normalized.citations,
        insufficientData: normalized.insufficientData,
        model: result.completion.model,
        usage: result.completion.usage,
        errorCode: null,
      });
    } catch (error) {
      const code =
        error && typeof error === "object" && "code" in error ? String((error as { code: unknown }).code) : "error";
      const message = error instanceof Error ? error.message : String(error);
      const expectedError = testCase.expected.errorCode;
      const passed = expectedError !== undefined && expectedError === code;
      cases.push({
        id: testCase.id,
        taskKind: testCase.taskKind,
        passed,
        failures: passed ? [] : [`провайдер вернул ошибку ${code}: ${message.slice(0, 200)}`],
        answer: null,
        citations: [],
        insufficientData: null,
        model: null,
        usage: null,
        errorCode: code,
      });
    }
  }

  const passed = cases.filter((testCase) => testCase.passed).length;
  const failed = cases.length - passed;
  return {
    dataset: options.dataset,
    promptVersion: options.promptVersion,
    model,
    startedAt,
    finishedAt: now().toISOString(),
    cases,
    passed,
    failed,
    passRate: cases.length === 0 ? 0 : Math.round((passed / cases.length) * 10_000) / 10_000,
  };
}

/** Сравнение прогонов по id случая: регрессии — то, что раньше проходило. */
export function diffEval(baseline: EvalReport, current: EvalReport): EvalDiff {
  const baselineById = new Map(baseline.cases.map((testCase) => [testCase.id, testCase]));
  const currentById = new Map(current.cases.map((testCase) => [testCase.id, testCase]));

  const regressions: string[] = [];
  const improvements: string[] = [];
  for (const [id, before] of baselineById) {
    const after = currentById.get(id);
    if (!after) continue;
    if (before.passed && !after.passed) regressions.push(id);
    if (!before.passed && after.passed) improvements.push(id);
  }

  const added = [...currentById.keys()].filter((id) => !baselineById.has(id)).sort();
  const removed = [...baselineById.keys()].filter((id) => !currentById.has(id)).sort();

  return {
    dataset: current.dataset,
    regressions: regressions.sort(),
    improvements: improvements.sort(),
    added,
    removed,
    // Сравнение честно только для одного набора и одного промпта.
    comparable:
      baseline.dataset === current.dataset && baseline.promptVersion === current.promptVersion,
  };
}
