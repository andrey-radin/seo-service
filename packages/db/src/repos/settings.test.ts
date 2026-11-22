import { describe, expect, it } from "vitest";
import { groupAcceptancesByUser } from "./settings";

/**
 * §25: сводка согласий для Admin UI. `groupAcceptancesByUser` — чистая
 * функция группировки (join'ается только в репо), проверяем без БД.
 */

describe("groupAcceptancesByUser", () => {
  it("группирует согласия пользователя по e-mail в порядке запроса", () => {
    const rows = [
      { userName: "Аня", userEmail: "a@x.ru", kind: "serp_tos" },
      { userName: "Аня", userEmail: "a@x.ru", kind: "home_ip" },
      { userName: "Боря", userEmail: "b@x.ru", kind: "go_tos" },
    ];
    expect(groupAcceptancesByUser(rows)).toEqual([
      { userName: "Аня", userEmail: "a@x.ru", kinds: ["serp_tos", "home_ip"] },
      { userName: "Боря", userEmail: "b@x.ru", kinds: ["go_tos"] },
    ]);
  });

  it("пустой список даёт пустой результат, а не ошибку", () => {
    expect(groupAcceptancesByUser([])).toEqual([]);
  });

  it("один пользователь с одним согласием — один элемент", () => {
    expect(
      groupAcceptancesByUser([{ userName: "Витя", userEmail: "v@x.ru", kind: "llm_data_policy" }]),
    ).toEqual([{ userName: "Витя", userEmail: "v@x.ru", kinds: ["llm_data_policy"] }]);
  });
});
