import { describe, expect, it } from "vitest";
import { buildFindingsTodo, todoCandidatesFromFindings } from "./from-findings";

/** F-T2-14 (§16.3): TO DO из находок — агрегация по правилу и приоритет. */

const FINDINGS = [
  {
    ruleId: "h1_missing",
    severity: "critical" as const,
    url: "https://site.test/a",
    data: { message: "Отсутствует H1" },
  },
  {
    ruleId: "h1_missing",
    severity: "critical" as const,
    url: "https://site.test/b",
    data: { message: "Отсутствует H1" },
  },
  {
    ruleId: "thin_content",
    severity: "warning" as const,
    url: "https://site.test/b",
    data: { message: "Мало текста" },
  },
  {
    ruleId: "title_missing",
    severity: "critical" as const,
    url: null,
    data: { message: "Отсутствует title" },
  },
];

describe("buildFindingsTodo", () => {
  it("агрегирует находки по правилу в site-задачу со списком URL", () => {
    const tasks = buildFindingsTodo(FINDINGS, { host: "site.test" });
    expect(tasks).toHaveLength(3);

    const h1 = tasks.find((task) => task.ruleId === "h1_missing")!;
    expect(h1.scope).toBe("site");
    expect(h1.scopeRef).toBe("site.test");
    expect(h1.affected.sort()).toEqual(["https://site.test/a", "https://site.test/b"]);
    expect(h1.titleRu).toBe("Отсутствует H1");
    expect(h1.impact).toBe(8);
    expect(h1.effort).toBe(2);

    // Находка без URL остаётся задачей, просто без affected.
    const title = tasks.find((task) => task.ruleId === "title_missing")!;
    expect(title.affected).toEqual([]);
  });

  it("сортирует по приоритету: critical с малым effort выше warning", () => {
    const tasks = buildFindingsTodo(FINDINGS, { host: "site.test" });
    expect(tasks[0]!.ruleId).toBe("title_missing");
    expect(tasks.at(-1)!.ruleId).toBe("thin_content");
    for (let index = 1; index < tasks.length; index += 1) {
      expect(tasks[index - 1]!.priority).toBeGreaterThanOrEqual(tasks[index]!.priority);
    }
  });

  it("scope=page даёт задачу на пару правило+URL", () => {
    const tasks = buildFindingsTodo(FINDINGS, { host: "site.test", scope: "page" });
    expect(tasks).toHaveLength(4);
    expect(tasks.map((task) => task.scope)).toEqual(["page", "page", "page", "page"]);
    expect(new Set(tasks.map((task) => task.scopeRef)).size).toBe(3);
  });

  it("неизвестное правило получает дефолтные impact/effort", () => {
    const [candidate] = todoCandidatesFromFindings(
      [
        {
          ruleId: "custom_rule",
          severity: "info",
          url: "https://site.test/",
          data: {},
        },
      ],
      { host: "site.test" },
    );
    expect(candidate!.impact).toBeUndefined();
    expect(candidate!.titleRu).toBe("custom_rule");
  });

  it("limit ограничивает число задач", () => {
    expect(buildFindingsTodo(FINDINGS, { host: "site.test", limit: 2 })).toHaveLength(2);
  });
});
