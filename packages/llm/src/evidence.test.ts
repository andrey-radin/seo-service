import { describe, expect, it } from "vitest";
import {
  EVIDENCE_LIMITS,
  renderEvidence,
  renderEvidenceItem,
  selectEvidence,
  type EvidenceFinding,
} from "./evidence";

/**
 * §9.8: отбор evidence. Тесты держат три обещания: приоритет считается, а не
 * «как пришло»; лимиты (20 находок, 3 примера, 500 символов) соблюдаются;
 * отброшенное честно посчитано, а не спрятано.
 */

function finding(overrides: Partial<EvidenceFinding> = {}): EvidenceFinding {
  return {
    ruleId: "title_length",
    severity: "warning",
    impact: 3,
    affected: 1,
    examples: ["https://example.com/a"],
    ...overrides,
  };
}

describe("selectEvidence — ранжирование", () => {
  it("critical×impact выше warning и info", () => {
    const selection = selectEvidence([
      finding({ ruleId: "info_rule", severity: "info", impact: 2 }),
      finding({ ruleId: "warning_rule", severity: "warning", impact: 3 }),
      finding({ ruleId: "critical_rule", severity: "critical", impact: 5 }),
    ]);
    expect(selection.items.map((item) => item.ruleId)).toEqual([
      "critical_rule",
      "warning_rule",
      "info_rule",
    ]);
  });

  it("при равном ранге выше тот, кто затрагивает больше страниц", () => {
    const selection = selectEvidence([
      finding({ ruleId: "few", affected: 2 }),
      finding({ ruleId: "many", affected: 40 }),
    ]);
    expect(selection.items[0]?.ruleId).toBe("many");
  });

  it("полностью детерминирован: одинаковый вход → одинаковый порядок", () => {
    const input = [
      finding({ ruleId: "b_rule", affected: 5 }),
      finding({ ruleId: "a_rule", affected: 5 }),
    ];
    const first = selectEvidence(input).items.map((item) => item.ruleId);
    const second = selectEvidence([...input].reverse()).items.map((item) => item.ruleId);
    expect(first).toEqual(second);
    expect(first).toEqual(["a_rule", "b_rule"]);
  });

  it("отсутствующий impact не роняет отбор: берётся средний", () => {
    const selection = selectEvidence([finding({ impact: undefined })]);
    expect(selection.items[0]?.impact).toBe(EVIDENCE_LIMITS.defaultImpact);
  });
});

describe("selectEvidence — лимиты", () => {
  it("не больше 20 находок, остальное посчитано отброшенным", () => {
    const many = Array.from({ length: 25 }, (_, index) =>
      finding({ ruleId: `rule_${String(index).padStart(2, "0")}` }),
    );
    const selection = selectEvidence(many);
    expect(selection.items).toHaveLength(EVIDENCE_LIMITS.maxFindings);
    expect(selection.droppedByCount).toBe(5);
    expect(selection.candidates).toBe(25);
  });

  it("не больше 3 примеров на правило", () => {
    const selection = selectEvidence([
      finding({ examples: ["a", "b", "c", "d", "e"] }),
    ]);
    expect(selection.items[0]?.examples).toEqual(["a", "b", "c"]);
  });

  it("пример длиннее 500 символов обрезается и считается", () => {
    const selection = selectEvidence([finding({ examples: ["u".repeat(900)] })]);
    const item = selection.items[0]!;
    expect(item.examplesTruncated).toBe(1);
    expect(item.examples[0]!.length).toBeLessThanOrEqual(EVIDENCE_LIMITS.maxExampleChars + 12);
    expect(item.examples[0]).toContain("[обрезано]");
  });

  it("дубли правил склеиваются в одну строку", () => {
    const selection = selectEvidence([
      finding({ ruleId: "dup", affected: 2, examples: ["a"] }),
      finding({ ruleId: "dup", affected: 7, examples: ["b"] }),
    ]);
    expect(selection.items).toHaveLength(1);
    expect(selection.items[0]?.affected).toBe(7);
    expect(selection.items[0]?.examples).toEqual(["a", "b"]);
  });

  it("при склейке берётся худшая важность", () => {
    const selection = selectEvidence([
      finding({ ruleId: "mixed", severity: "info" }),
      finding({ ruleId: "mixed", severity: "critical" }),
    ]);
    expect(selection.items[0]?.severity).toBe("critical");
  });
});

describe("selectEvidence — бюджет токенов", () => {
  it("не влезшее в бюджет считается отброшенным, а не подмешивается", () => {
    const many = Array.from({ length: 10 }, (_, index) =>
      finding({ ruleId: `rule_${index}`, examples: ["https://example.com/page"] }),
    );
    const selection = selectEvidence(many, { tokenBudget: 40 });
    expect(selection.items.length).toBeGreaterThan(0);
    expect(selection.items.length).toBeLessThan(10);
    expect(selection.droppedByBudget).toBeGreaterThan(0);
    expect(selection.estimatedTokens).toBeLessThanOrEqual(40 + 20);
  });

  it("нулевой бюджет → пустой отбор без падения", () => {
    const selection = selectEvidence([finding()], { tokenBudget: 0 });
    expect(selection.items).toEqual([]);
    expect(selection.droppedByBudget).toBe(1);
    expect(renderEvidence(selection.items)).toBe("Находок нет.");
  });
});

describe("renderEvidence", () => {
  it("строка содержит правило, важность, impact и охват", () => {
    const item = selectEvidence([finding({ affected: 12 })]).items[0]!;
    const line = renderEvidenceItem(item);
    expect(line).toContain("title_length");
    expect(line).toContain("warning");
    expect(line).toContain("impact 3");
    expect(line).toContain("страниц 12");
  });

  it("правило без примеров не выглядит как «пусто»", () => {
    const item = selectEvidence([finding({ examples: [] })]).items[0]!;
    expect(renderEvidenceItem(item)).toContain("примеров нет");
  });
});
