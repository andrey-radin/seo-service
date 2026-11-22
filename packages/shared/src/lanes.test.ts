import { describe, expect, it } from "vitest";
import { LaneResolutionError, resolveLane } from "./lanes";

/**
 * PH-01 волна 2: LLM-рубрики живут только в service-lane — им не нужен
 * браузер. Регрессия: без правила `resolveLane` бросал `No lane rule`,
 * и постановка run падала ещё до хендлера.
 */

describe("resolveLane: LLM-рубрики", () => {
  it("meta_tag_edit и topics_generate — service-lane", () => {
    expect(resolveLane("meta_tag_edit")).toBe("service");
    expect(resolveLane("topics_generate")).toBe("service");
  });

  it("неизвестный kind по-прежнему без правила", () => {
    expect(() => resolveLane("no_such_kind" as never)).toThrow(LaneResolutionError);
  });
});
