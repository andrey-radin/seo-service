import { describe, expect, it } from "vitest";
import { requiredAcceptances } from "./acceptances";

/**
 * §25: единая матрица согласий. Функция чистая — проверяем без БД, чтобы
 * правила были видны целиком (в т.ч. для `enqueueUnit`, который зовёт её же).
 */

describe("requiredAcceptances", () => {
  it("обычный аудит не требует согласий", () => {
    expect(
      requiredAcceptances({ kind: "audit", units: [{ kind: "crawl" }, { kind: "checks" }] }),
    ).toEqual([]);
  });

  it("SERP браузером требует serp_tos и home_ip, облаком — нет", () => {
    const units = [{ kind: "serp_collect" as const }];
    expect(requiredAcceptances({ kind: "tool", units })).toEqual(["serp_tos", "home_ip"]);
    expect(requiredAcceptances({ kind: "tool", units, method: "browser" })).toEqual([
      "serp_tos",
      "home_ip",
    ]);
    expect(requiredAcceptances({ kind: "tool", units, method: "cloud" })).toEqual([]);
  });

  it("Wordstat через агент требует wordstat_tos, через облако — нет", () => {
    expect(
      requiredAcceptances({
        kind: "tool",
        units: [{ kind: "wordstat_collect", wordstatSource: "agent" }],
      }),
    ).toEqual(["wordstat_tos"]);
    expect(
      requiredAcceptances({
        kind: "tool",
        units: [{ kind: "wordstat_collect", wordstatSource: "cloud" }],
      }),
    ).toEqual([]);
    // Источник ещё не разрешён — согласие не требуется на этом шаге.
    expect(
      requiredAcceptances({ kind: "tool", units: [{ kind: "wordstat_collect" }] }),
    ).toEqual([]);
  });

  it("нейро-проверка требует neuro_engine_tos, workspace — ещё и общий аккаунт", () => {
    expect(
      requiredAcceptances({ kind: "neuro", units: [{ kind: "neuro_check" }] }),
    ).toEqual(["neuro_engine_tos"]);
    expect(
      requiredAcceptances({
        kind: "neuro",
        units: [{ kind: "neuro_check" }],
        neuroSessionScope: "workspace",
      }),
    ).toEqual(["neuro_engine_tos", "neuro_shared_account"]);
  });

  it("любой LLM-kind требует llm_data_policy и go_tos (§25, QA-03)", () => {
    for (const kind of [
      "llm_interpret",
      "content_generate",
      "meta_tag_edit",
      "topics_generate",
      "project_chat",
    ] as const) {
      expect(requiredAcceptances({ kind: "tool", units: [{ kind }] })).toEqual([
        "llm_data_policy",
        "go_tos",
      ]);
    }
  });

  it("согласия объединяются без дублей", () => {
    const required = requiredAcceptances({
      kind: "pipeline",
      units: [{ kind: "serp_collect" }, { kind: "llm_interpret" }, { kind: "content_generate" }],
      method: "browser",
    });
    expect(required).toEqual(["serp_tos", "home_ip", "llm_data_policy", "go_tos"]);
  });
});
