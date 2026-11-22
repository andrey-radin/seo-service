import { describe, expect, it } from "vitest";
import {
  LLM_TASKS,
  LLM_TASK_LABELS,
  chooseTaskModel,
  evaluateModelPolicy,
  needsTrainingConsent,
  type LlmModelFacts,
  type LlmPolicyConfig,
} from "./policy";

/**
 * §9.4: политика LLM. Тесты фиксируют не «настройки», а обещания:
 * strict не пускает обучающиеся/хранящие модели, relaxed требует осознанного
 * opt-in, custom не запрещает, но показывает риск. Подтверждение владельца
 * требуется ровно там, где модель обучается на данных.
 */

function facts(overrides: Partial<LlmModelFacts> = {}): LlmModelFacts {
  return {
    id: "model-a",
    trainsOnData: false,
    retentionDays: 0,
    regionRestrictions: [],
    billing: "go_included",
    availableVia: "both",
    enabled: true,
    health: "ok",
    ...overrides,
  };
}

const STRICT: LlmPolicyConfig = { mode: "strict" };
const RELAXED: LlmPolicyConfig = { mode: "relaxed" };
const CUSTOM: LlmPolicyConfig = { mode: "custom" };

describe("evaluateModelPolicy — strict", () => {
  it("чистая модель допускается без предупреждений", () => {
    const decision = evaluateModelPolicy(facts(), STRICT);
    expect(decision.allowed).toBe(true);
    expect(decision.requiresConfirmation).toBe(false);
    expect(decision.blockers).toEqual([]);
    expect(decision.warnings).toEqual([]);
  });

  it("обучение на данных запрещено", () => {
    const decision = evaluateModelPolicy(facts({ trainsOnData: true }), STRICT);
    expect(decision.allowed).toBe(false);
    expect(decision.blockers.join(" ")).toContain("обучается");
  });

  it("хранение дольше нуля запрещено", () => {
    const decision = evaluateModelPolicy(facts({ retentionDays: 30 }), STRICT);
    expect(decision.allowed).toBe(false);
    expect(decision.blockers.join(" ")).toContain("30");
  });

  it("неизвестный срок хранения — предупреждение, не блокировка", () => {
    const decision = evaluateModelPolicy(facts({ retentionDays: null }), STRICT);
    expect(decision.allowed).toBe(true);
    expect(decision.warnings.join(" ")).toContain("не сообщает срок");
  });

  it("недоступность в РФ запрещена", () => {
    const decision = evaluateModelPolicy(facts({ regionRestrictions: ["RU"] }), STRICT);
    expect(decision.allowed).toBe(false);
    expect(decision.blockers.join(" ")).toContain("RU");
  });

  it("оплата с баланса запрещена", () => {
    const decision = evaluateModelPolicy(facts({ billing: "balance" }), STRICT);
    expect(decision.allowed).toBe(false);
    expect(decision.blockers.join(" ")).toContain("баланс");
  });

  it("выключенная модель и исчезнувшая модель не проходят", () => {
    expect(evaluateModelPolicy(facts({ enabled: false }), STRICT).allowed).toBe(false);
    expect(evaluateModelPolicy(facts({ health: "missing" }), STRICT).allowed).toBe(false);
  });

  it("free-модель только через opencode при availableVia=api — запрет (§9.2)", () => {
    const decision = evaluateModelPolicy(
      facts({ billing: "free_opencode_only", availableVia: "api" }),
      CUSTOM,
    );
    expect(decision.allowed).toBe(false);
    expect(decision.blockers.join(" ")).toContain("opencode");
  });
});

describe("evaluateModelPolicy — relaxed", () => {
  it("хранение допустимо с предупреждением", () => {
    const decision = evaluateModelPolicy(facts({ retentionDays: 7 }), RELAXED);
    expect(decision.allowed).toBe(true);
    expect(decision.warnings.join(" ")).toContain("7");
  });

  it("обучение на данных без opt-in запрещено", () => {
    const decision = evaluateModelPolicy(facts({ trainsOnData: true }), RELAXED);
    expect(decision.allowed).toBe(false);
    expect(decision.blockers.join(" ")).toContain("opt-in");
  });

  it("с opt-in обучение разрешено, но требует подтверждения", () => {
    const decision = evaluateModelPolicy(facts({ trainsOnData: true }), {
      mode: "relaxed",
      perModelOverrides: { "model-a": { allowTrainsOnData: true } },
    });
    expect(decision.allowed).toBe(true);
    expect(decision.requiresConfirmation).toBe(true);
    expect(decision.warnings.join(" ")).toContain("послаблением");
  });

  it("баланс — предупреждение, а не запрет", () => {
    const decision = evaluateModelPolicy(facts({ billing: "balance" }), RELAXED);
    expect(decision.allowed).toBe(true);
    expect(decision.warnings.join(" ")).toContain("баланса");
  });

  it("недоступность в РФ остаётся запретом", () => {
    expect(
      evaluateModelPolicy(facts({ regionRestrictions: ["RU"] }), RELAXED).allowed,
    ).toBe(false);
  });
});

describe("evaluateModelPolicy — custom", () => {
  it("ничего не запрещает, но риск показывает", () => {
    const decision = evaluateModelPolicy(
      facts({ trainsOnData: true, retentionDays: 90, billing: "balance", regionRestrictions: ["RU"] }),
      CUSTOM,
    );
    expect(decision.allowed).toBe(true);
    expect(decision.requiresConfirmation).toBe(true);
    expect(decision.warnings.length).toBeGreaterThanOrEqual(3);
  });

  it("выключенная модель не проходит и в custom", () => {
    expect(evaluateModelPolicy(facts({ enabled: false }), CUSTOM).allowed).toBe(false);
  });
});

describe("needsTrainingConsent", () => {
  it("подтверждение требуется только для обучающейся модели, которая проходит политику", () => {
    expect(needsTrainingConsent(facts(), CUSTOM)).toBe(false);
    expect(needsTrainingConsent(facts({ trainsOnData: true }), CUSTOM)).toBe(true);
    // В strict она не проходит — подтверждать нечего, её просто нельзя.
    expect(needsTrainingConsent(facts({ trainsOnData: true }), STRICT)).toBe(false);
  });
});

describe("chooseTaskModel", () => {
  const catalog = new Map<string, LlmModelFacts>([
    ["clean", facts({ id: "clean" })],
    ["dirty", facts({ id: "dirty", trainsOnData: true })],
    ["retained", facts({ id: "retained", retentionDays: 30 })],
  ]);

  it("берёт настроенную модель, если она проходит", () => {
    const choice = chooseTaskModel({
      preferred: "clean",
      fallback: [],
      defaultModel: "clean",
      facts: catalog,
      policy: STRICT,
    });
    expect(choice).toMatchObject({ model: "clean", source: "setting", reason: null });
  });

  it("настройка не проходит — идёт по fallback-цепочке", () => {
    const choice = chooseTaskModel({
      preferred: "dirty",
      fallback: ["clean"],
      defaultModel: "dirty",
      facts: catalog,
      policy: STRICT,
    });
    expect(choice.model).toBe("clean");
    expect(choice.source).toBe("fallback");
    expect(choice.skipped.map((entry) => entry.model)).toEqual(["dirty"]);
    expect(choice.skipped[0]?.blockers.join(" ")).toContain("обучается");
  });

  it("настройка и замены не проходят — берётся дефолт, если он чист", () => {
    const choice = chooseTaskModel({
      preferred: "retained",
      fallback: [],
      defaultModel: "clean",
      facts: catalog,
      policy: STRICT,
    });
    expect(choice).toMatchObject({ model: "clean", source: "default" });
  });

  it("ничего не проходит — null с причиной, а не «первая попавшаяся»", () => {
    const choice = chooseTaskModel({
      preferred: "dirty",
      fallback: ["retained"],
      defaultModel: "dirty",
      facts: catalog,
      policy: STRICT,
    });
    expect(choice.model).toBeNull();
    expect(choice.reason).toContain("политику");
    expect(choice.skipped).toHaveLength(2);
  });

  it("модель вне каталога считается недоступной", () => {
    const choice = chooseTaskModel({
      preferred: "unknown",
      fallback: [],
      defaultModel: "clean",
      facts: catalog,
      policy: STRICT,
    });
    expect(choice.model).toBe("clean");
    expect(choice.skipped[0]).toEqual({ model: "unknown", blockers: ["модели нет в каталоге"] });
  });

  it("дубли в цепочке не проверяются дважды", () => {
    const choice = chooseTaskModel({
      preferred: "clean",
      fallback: ["clean", "clean"],
      defaultModel: "clean",
      facts: catalog,
      policy: STRICT,
    });
    expect(choice.skipped).toEqual([]);
    expect(choice.model).toBe("clean");
  });
});

describe("LLM_TASKS", () => {
  it("каждая задача имеет русскую подпись", () => {
    for (const task of LLM_TASKS) {
      expect(LLM_TASK_LABELS[task]).toBeTruthy();
    }
  });

  it("все работающие LLM-шаги покрыты списком", () => {
    for (const task of [
      "diagnostics_narrative",
      "content_generate",
      "meta_tag_edit",
      "topics_generate",
      "project_chat",
    ] as const) {
      expect(LLM_TASKS).toContain(task);
    }
  });
});
