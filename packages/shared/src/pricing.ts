/**
 * Стоимость unit-джоб в кредитах (§14). Единственный источник правды:
 * БД сидируется этими значениями, `packages/tools` считает смету по ним.
 *
 * Ключ — unit-строка (не tool_id из UI): одна и та же цена используется
 * разными инструментами.
 */

export interface ToolCost {
  toolId: string;
  creditsPerUnit: number;
  unit: string;
}

export const TOOL_COSTS: readonly ToolCost[] = [
  { toolId: "serp.query", creditsPerUnit: 1, unit: "query" },
  { toolId: "serp.page", creditsPerUnit: 1, unit: "serp_page" },
  { toolId: "wordstat.phrase", creditsPerUnit: 1, unit: "phrase_type" },
  { toolId: "crawl.page", creditsPerUnit: 0.1, unit: "page" },
  { toolId: "llm.call", creditsPerUnit: 5, unit: "logical_call" },
  { toolId: "neuro.check", creditsPerUnit: 2, unit: "check" },
  { toolId: "index.api", creditsPerUnit: 0.2, unit: "url" },
  { toolId: "sitemap.url", creditsPerUnit: 0.1, unit: "url" },
  { toolId: "tech.url", creditsPerUnit: 0.1, unit: "url" },
  { toolId: "suggest.request", creditsPerUnit: 0.1, unit: "endpoint_request" },
  { toolId: "mirror.check", creditsPerUnit: 0.1, unit: "variant" },
  { toolId: "subdomain.check", creditsPerUnit: 0.1, unit: "subdomain" },
  { toolId: "psi.url", creditsPerUnit: 0.5, unit: "url" },
  { toolId: "speller.page", creditsPerUnit: 0.1, unit: "url" },
  // F-T3-05: LanguageTool — бесплатный публичный/self-hosted API, как Спеллер.
  { toolId: "languagetool.page", creditsPerUnit: 0.1, unit: "url" },
  // Патч v3.8.1 §5: локальная обработка файла, без внешних API — 0 кредитов.
  { toolId: "ai_bot_logs.file", creditsPerUnit: 0, unit: "file" },
] as const;

const COST_BY_ID = new Map(TOOL_COSTS.map((entry) => [entry.toolId, entry]));

export function creditsPerUnit(toolId: string): number {
  const entry = COST_BY_ID.get(toolId);
  if (!entry) {
    throw new Error(`Unknown tool cost id: ${toolId}`);
  }
  return entry.creditsPerUnit;
}

export function creditsFor(toolId: string, units: number): number {
  if (!Number.isInteger(units) || units < 0) {
    throw new Error(`Invalid unit count for ${toolId}: ${units}`);
  }
  return Math.round(creditsPerUnit(toolId) * units * 10_000) / 10_000;
}
