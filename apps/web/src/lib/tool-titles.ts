import { listPipelines, listTools } from "@seo/tools";

/**
 * Человекочитаемые названия запусков: runs.tool_id хранит id инструмента
 * (`quick_audit`) или сценария (`pipeline:weekly_audit`). В UI показываем
 * titleRu из реестра, незнакомые id — как есть.
 */

const TOOL_TITLES = new Map(listTools().map((tool) => [tool.id, tool.titleRu]));
const PIPELINE_TITLES = new Map(
  listPipelines().map((pipeline) => [`pipeline:${pipeline.id}`, pipeline.titleRu]),
);

export const RUN_KIND_LABELS: Record<string, string> = {
  audit: "аудит",
  tool: "инструмент",
  pipeline: "сценарий",
  import: "импорт",
  neuro: "нейро-проверка",
};

export { RUN_STATUS_LABELS } from "@/lib/run-status";

export function matchingRunTools(needle: string) {
  return [...TOOL_TITLES, ...PIPELINE_TITLES]
    .filter(([, title]) => title.toLowerCase().includes(needle))
    .map(([id]) => id);
}

export function runToolLabel(toolId: string | null | undefined): string | null {
  if (!toolId) return null;
  return PIPELINE_TITLES.get(toolId) ?? TOOL_TITLES.get(toolId) ?? toolId;
}
