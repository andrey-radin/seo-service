import { describe, expect, it } from "vitest";
import { LaneResolutionError, resolveLane, resolveMethodAtEnqueue } from "./lanes";

/**
 * PH-01 волна 2: LLM-рубрики живут только в service-lane — им не нужен
 * браузер. Регрессия: без правила `resolveLane` бросал `No lane rule`,
 * и постановка run падала ещё до хендлера.
 */

describe("resolveMethodAtEnqueue: честная доступность браузера", () => {
  it("auto без cloud и browser возвращает no_method_available", () => {
    expect(resolveMethodAtEnqueue({
      method: "auto",
      engine: "yandex",
      hasCloudKey: false,
      cloudBudgetAvailable: false,
      browserAvailable: false,
    })).toEqual({ method: null, reason: "no_method_available" });
  });

  it("явный browser и Google не обходят отсутствие capability", () => {
    for (const method of ["browser", "cloud", "auto"] as const) {
      expect(resolveMethodAtEnqueue({
        method,
        engine: "google",
        hasCloudKey: true,
        cloudBudgetAvailable: true,
        browserAvailable: false,
      })).toEqual({ method: null, reason: "no_method_available" });
    }
    expect(resolveMethodAtEnqueue({
      method: "browser",
      engine: "yandex",
      hasCloudKey: true,
      cloudBudgetAvailable: true,
      browserAvailable: false,
    })).toEqual({ method: null, reason: "no_method_available" });
  });

  it("доступный browser сохраняет auto fallback и деградацию", () => {
    expect(resolveMethodAtEnqueue({
      method: "auto",
      engine: "yandex",
      hasCloudKey: false,
      cloudBudgetAvailable: false,
      browserAvailable: true,
    })).toEqual({ method: "browser", degraded: "cloud_key_missing" });
  });
});

describe("resolveLane: браузерные проверки", () => {
  it("parser_canary идёт в browser-lane (поднимает живые профили)", () => {
    expect(resolveLane("parser_canary")).toBe("browser");
    expect(resolveLane("neuro_session_health")).toBe("browser");
  });
});

describe("resolveLane: renderJs", () => {
  it("tool_run и checks идут в browser только с renderJs=true", () => {
    expect(resolveLane("tool_run", {})).toBe("service");
    expect(resolveLane("checks", {})).toBe("service");
    expect(resolveLane("tool_run", { renderJs: true })).toBe("browser");
    expect(resolveLane("checks", { renderJs: true })).toBe("browser");
    expect(resolveLane("text_analysis", { renderJs: true })).toBe("browser");
    expect(resolveLane("optimization_score", { renderJs: true })).toBe("browser");
  });
});

describe("resolveLane: LLM-рубрики", () => {
  it("meta_tag_edit и topics_generate — service-lane", () => {
    expect(resolveLane("meta_tag_edit")).toBe("service");
    expect(resolveLane("topics_generate")).toBe("service");
  });

  it("неизвестный kind по-прежнему без правила", () => {
    expect(() => resolveLane("no_such_kind" as never)).toThrow(LaneResolutionError);
  });
});
