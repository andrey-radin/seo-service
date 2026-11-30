import { describe, expect, it } from "vitest";
import { buildToolCatalog } from "./tool-catalog";

describe("buildToolCatalog", () => {
  it("keeps only standalone marketer tools in categorized primary groups", () => {
    const tools = [
      { id: "quick_audit" },
      { id: "wordstat_collect" },
      { id: "seo_tags" },
      { id: "project_delete" },
      { id: "html_editor" },
      { id: "future_tool" },
    ];
    const result = buildToolCatalog(tools);
    expect(result.groups.flatMap((group) => group.tools.map((tool) => tool.id))).toEqual([
      "wordstat_collect",
      "seo_tags",
    ]);
    expect(result.advanced.map((tool) => tool.id)).toEqual(["html_editor", "future_tool"]);
    expect(result.contextual.map((tool) => tool.id)).toEqual(["project_delete"]);
    expect(result.hidden.map((tool) => tool.id)).toEqual(["quick_audit"]);
  });
});
