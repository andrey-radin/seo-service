import { describe, expect, it } from "vitest";
import { listTools } from "@seo/tools";
import { buildToolCatalog, REQUIREMENT_LABELS, toolRequirement } from "./tool-catalog";

describe("toolRequirement", () => {
  it("помечает инструменты, которым нужен OAuth Яндекса", () => {
    for (const id of ["wordstat_collect", "webmaster_queries", "index_check", "index_submit", "traffic_sync"]) {
      expect(toolRequirement(id)).toBe("yandex");
    }
  });

  it("помечает LLM-инструменты", () => {
    for (const id of ["seo_article", "geo_materials", "seo_metatags", "seo_topics", "project_chat", "content_produce"]) {
      expect(toolRequirement(id)).toBe("llm");
    }
  });

  it("не помечает инструменты без внешних ключей", () => {
    for (const id of ["site_structure", "tech_checks", "serp_top", "generators", "kpi_calculator", "copywriting_brief", "query_analysis", "growth_advice"]) {
      expect(toolRequirement(id)).toBeNull();
    }
  });

  it("все помеченные id существуют в реестре инструментов", () => {
    const ids = new Set(listTools().map((tool) => tool.id));
    const catalog = buildToolCatalog(listTools());
    const visible = [...catalog.groups.flatMap((group) => group.tools), ...catalog.advanced];
    for (const tool of visible) {
      const requirement = toolRequirement(tool.id);
      if (requirement) {
        expect(ids.has(tool.id)).toBe(true);
        expect(REQUIREMENT_LABELS[requirement]).toBeTruthy();
      }
    }
  });
});
