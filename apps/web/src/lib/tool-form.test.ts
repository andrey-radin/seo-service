import { describe, expect, it } from "vitest";
import { formValuesToInputs, type RunFormSpec } from "./run-form-spec";
import { pipelineFormSpec, toolFormSpec } from "./tool-form";

/** Форма запуска (§15): схема → поля, значения → вход инструмента. */

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";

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

  it("регион — множественный выбор, набор фраз — выпадающий список проекта", () => {
    const spec = toolFormSpec("competitors_discovery");
    const region = spec.fields.find((field) => field.name === "region");
    expect(region?.kind).toBe("regions");

    const pipeline = pipelineFormSpec("competitors");
    const keywordSet = pipeline.fields.find((field) => field.name === "keywordSetId");
    expect(keywordSet?.kind).toBe("keywordSet");
    expect(keywordSet?.requiresProject).toBe(true);

    // seedCrawl — служебный флаг, обычному пользователю не показываем.
    const seed = pipeline.fields.find((field) => field.name === "seedCrawl");
    expect(seed).toBeUndefined();
  });

  it("массив enum рендерится как чек-боксы", () => {
    const spec = toolFormSpec("extra_audit_categories");
    const categories = spec.fields.find((field) => field.name === "categories");
    expect(categories?.kind).toBe("multiEnum");
    expect(categories?.options).toContain("a11y");
  });

  it("сценарий отдаёт число шагов", () => {
    const spec = pipelineFormSpec("quick_audit");
    expect(spec.kind).toBe("pipeline");
    expect(spec.steps).toBeGreaterThan(1);
  });

  it("AI-боты используют tenant-owned importFileId вместо server path", () => {
    const spec = toolFormSpec("ai_bot_logs");
    const field = spec.fields.find((item) => item.name === "importFileId");
    expect(field).toMatchObject({ kind: "importFile", required: true, requiresProject: true });
    expect(field?.hint).toContain("Серверные пути не принимаются");
    expect(spec.fields.some((item) => item.name === "filePath")).toBe(false);

    const { inputs, issues } = formValuesToInputs(
      spec,
      { importFileId: "33333333-3333-4333-8333-333333333333" },
      PROJECT_ID,
    );
    expect(issues).toEqual([]);
    expect(inputs[0]?.importFileId).toBe("33333333-3333-4333-8333-333333333333");
  });

  it("неизвестный инструмент — ToolNotFoundError", () => {
    expect(() => toolFormSpec("no_such_tool")).toThrow(/Unknown tool/);
  });
});

describe("formValuesToInputs", () => {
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
    const { inputs, issues } = formValuesToInputs(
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
    expect(inputs).toHaveLength(1);
    expect(inputs[0]).toEqual({
      projectId: "11111111-1111-4111-8111-111111111111",
      url: "https://example.com/",
      limit: 500,
      renderJs: true,
      phrases: ["купить окна", "пластиковые окна"],
      params: { depth: 2 },
    });
  });

  it("пустые необязательные поля опускаются — работают defaults схемы", () => {
    const { inputs, issues } = formValuesToInputs(spec, { url: "https://example.com/" }, null);
    expect(issues).toEqual([]);
    expect(inputs[0]).toEqual({ url: "https://example.com/" });
  });

  it("сообщает об обязательных, битых числах и JSON", () => {
    const { issues } = formValuesToInputs(
      spec,
      { url: "", limit: "abc", params: "{oops}" },
      null,
    );
    expect(issues).toHaveLength(3);
    expect(issues[0]).toContain("URL");
    expect(issues[1]).toContain("Лимит");
    expect(issues[2]).toContain("Параметры");
  });

  it("несколько регионов раскрываются в отдельные запуски", () => {
    const regionSpec: RunFormSpec = {
      kind: "tool",
      id: "test",
      titleRu: "Тест",
      descriptionRu: "",
      acceptsProject: false,
      fields: [
        { name: "region", label: "Регионы", kind: "regions", required: true, defaultValue: "" },
        { name: "checks", label: "Проверки", kind: "multiEnum", required: false, defaultValue: "", options: ["a11y", "perf"] },
      ],
    };
    const { inputs, issues } = formValuesToInputs(
      regionSpec,
      { region: "213,2", checks: "a11y,perf" },
      null,
    );
    expect(issues).toEqual([]);
    expect(inputs).toEqual([
      { region: "213", checks: ["a11y", "perf"] },
      { region: "2", checks: ["a11y", "perf"] },
    ]);
  });

  it("пустой обязательный регион — ошибка", () => {
    const regionSpec: RunFormSpec = {
      kind: "tool",
      id: "test",
      titleRu: "Тест",
      descriptionRu: "",
      acceptsProject: false,
      fields: [
        { name: "region", label: "Регионы", kind: "regions", required: true, defaultValue: "" },
      ],
    };
    const { issues } = formValuesToInputs(regionSpec, { region: "" }, null);
    expect(issues[0]).toContain("регион");
  });
});
