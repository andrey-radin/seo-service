import { describe, expect, it } from "vitest";
import { CHAT_LIMITS, isTerminal, TERMINAL_RUN_STATUSES } from "./chat-spec";

/**
 * UI-04: опрос статуса запуска чата прекращается только на терминальных
 * статусах. `paused` терминальным не считается — запуск могут возобновить,
 * и ответ ещё появится.
 */

describe("isTerminal", () => {
  it("терминальные статусы запуска", () => {
    for (const status of TERMINAL_RUN_STATUSES) {
      expect(isTerminal(status)).toBe(true);
    }
  });

  it("queued/running/paused — опрос продолжается", () => {
    for (const status of ["queued", "running", "paused"]) {
      expect(isTerminal(status)).toBe(false);
    }
  });

  it("неизвестный статус не считается терминальным", () => {
    expect(isTerminal("something_new")).toBe(false);
  });
});

describe("CHAT_LIMITS", () => {
  it("совпадают с границами chatPayloadSchema (packages/retrieval)", () => {
    // Значения дублируются намеренно: клиент не может импортировать
    // node-only пакет (import-graph). При изменении схемы правится и здесь.
    expect(CHAT_LIMITS.minQuestion).toBe(3);
    expect(CHAT_LIMITS.maxQuestion).toBe(1_000);
    expect(CHAT_LIMITS.defaultTopK).toBe(12);
  });
});
