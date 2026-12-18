import { describe, expect, it } from "vitest";
import { ContentTransitionError, assertContentTransition, canTransitionContent } from "./state-machine";

describe("content state machine", () => {
  it("разрешает последовательный production-путь и повторную публикацию", () => {
    const path = ["reserved", "briefed", "drafting", "draft", "fact_check", "review", "approved", "publishing", "published"] as const;
    for (let index = 1; index < path.length; index += 1) {
      expect(canTransitionContent(path[index - 1]!, path[index]!)).toBe(true);
    }
    expect(canTransitionContent("draft", "approved")).toBe(false);
    // Повторная публикация уже опубликованной версии разрешена отдельным
    // publishing-переходом; refresh при этом начинает новую reserved-версию.
    expect(canTransitionContent("published", "publishing")).toBe(true);
  });

  it("не разрешает публикацию напрямую из review", () => {
    expect(() => assertContentTransition("review", "published")).toThrow(ContentTransitionError);
  });

  it("запрещает повторное утверждение после публикации", () => {
    expect(canTransitionContent("published", "approved")).toBe(false);
    expect(canTransitionContent("published", "rolled_back")).toBe(true);
  });

  it("разрешает refresh опубликованной или откатанной версии", () => {
    expect(canTransitionContent("published", "reserved")).toBe(true);
    expect(canTransitionContent("rolled_back", "reserved")).toBe(true);
  });

  it("позволяет возобновить blocked/rejected/failed, но не архивированные данные", () => {
    expect(canTransitionContent("blocked", "draft")).toBe(true);
    expect(canTransitionContent("rejected", "drafting")).toBe(true);
    expect(canTransitionContent("failed", "review")).toBe(true);
    expect(canTransitionContent("archived", "draft")).toBe(false);
    expect(canTransitionContent("archived", "planned")).toBe(true);
  });
});
