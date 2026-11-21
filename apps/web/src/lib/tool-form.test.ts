import { describe, expect, it } from "vitest";
import { formValuesToInput, type RunFormSpec } from "./run-form-spec";
import { pipelineFormSpec, toolFormSpec } from "./tool-form";

/** Форма запуска (§15): схема → поля, значения → вход инструмента. */

describe("toolFormSpec", () => {
  it("строит поля из схемы и отдельно отмечает выбор проекта", () => {
    const spec = toolFormSpec("quick_audit");
    expect(spec.kind).toBe("tool");
    expect(spec.acceptsProject).toBe(true);
    const names = spec.fields.map((field) => field.name);
    expect(names).toContain("url");
    expect(names).not.toContain("projectId");
    const url = spec.fields.find((field) => field.name === "url");
    expect(url).toMatchObject({ kind: "string", required: true, label: "URL страницы" });
  });

  it("enum-поля получают список значений из схемы", () => {
    const spec = toolFormSpec("serp_top");
    const device = spec.fields.find((field) => field.name === "device");
    expect(device?.kind).toBe("enum");
    expect(device?.options).toEqual(["desktop", "mobile", "tablet"]);
  });

  it("сценарий отдаёт число шагов", () => {
    const spec = pipelineFormSpec("quick_audit");
    expect(spec.kind).toBe("pipeline");
    expect(spec.steps).toBeGreaterThan(1);
  });

  it("неизвестный инструмент — ToolNotFoundError", () => {
    expect(() => toolFormSpec("no_such_tool")).toThrow(/Unknown tool/);
  });
});

describe("formValuesToInput", () => {
  const spec: RunFormSpec = {
    kind: "tool",
    id: "test",
    titleRu: "Тест",
    descriptionRu: "",
    acceptsProject: true,
    fields: [
      { name: "url", label: "URL", kind: "string", required: true, defaultValue: "" },
      { name: "limit", label: "Лимит", kind: "number", required: false, defaultValue: "300" },
      { name: "renderJs", label: "JS", kind: "boolean", required: false, defaultValue: "" },
      { name: "phrases", label: "Фразы", kind: "lines", required: false, defaultValue: "" },
      { name: "params", label: "Параметры", kind: "json", required: false, defaultValue: "" },
    ],
  };

  it("приводит типы и прокидывает projectId", () => {
    const { input, issues } = formValuesToInput(
      spec,
      {
        url: "https://example.com/",
        limit: "500",
        renderJs: "true",
        phrases: "купить окна\n\n  пластиковые окна  ",
        params: '{"depth":2}',
      },
      "11111111-1111-4111-8111-111111111111",
    );
    expect(issues).toEqual([]);
    expect(input).toEqual({
      projectId: "11111111-1111-4111-8111-111111111111",
      url: "https://example.com/",
      limit: 500,
      renderJs: true,
      phrases: ["купить окна", "пластиковые окна"],
      params: { depth: 2 },
    });
  });

  it("пустые необязательные поля опускаются — работают defaults схемы", () => {
    const { input, issues } = formValuesToInput(spec, { url: "https://example.com/" }, null);
    expect(issues).toEqual([]);
    expect(input).toEqual({ url: "https://example.com/" });
  });

  it("сообщает об обязательных, битых числах и JSON", () => {
    const { issues } = formValuesToInput(
      spec,
      { url: "", limit: "abc", params: "{oops}" },
      null,
    );
    expect(issues).toHaveLength(3);
    expect(issues[0]).toContain("URL");
    expect(issues[1]).toContain("Лимит");
    expect(issues[2]).toContain("Параметры");
  });
});
