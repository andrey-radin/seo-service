const SCENARIO_WRAPPER_IDS = new Set([
  "quick_audit",
  "full_diagnostics",
  "monitoring",
  "neuro_monitoring",
  "seo_tags_by_query",
  "content_produce",
  "content_release",
]);

/** Действия, которые принадлежат проекту и не должны быть карточками каталога. */
const PROJECT_CONTEXT_IDS = new Set([
  "topvisor_import",
  "list_import",
  "traffic_sync",
  "project_export",
  "project_report",
  "weekly_digest",
  "project_delete",
  "url_groups",
  "project_events",
  "region_binding",
  "project_chat",
  "content_plan",
  "content_refresh",
  "growth_advice",
]);

/** Служебные операции: доступны по прямому URL/API, но не нужны маркетологу. */
const SERVICE_IDS = new Set([
  "embedding_build",
  "extra_audit_categories",
  "parser_canary",
]);

const GROUP_DEFINITIONS = [
  {
    id: "semantics",
    title: "Семантика и позиции",
    description: "Сбор фраз, кластеризация, поисковая выдача, конкуренты и индексация.",
    ids: [
      "wordstat_collect",
      "suggest_collect",
      "webmaster_queries",
      "serp_position_check",
      "serp_top",
      "competitors_discovery",
      "index_check",
      "index_submit",
      "cannibalization",
      "competitor_semantics",
      "semantic_similarity",
      "query_analysis",
      "serp_metrics",
      "cluster_by_top",
    ],
  },
  {
    id: "audit",
    title: "Аудит сайта",
    description: "Структура, технические ошибки, sitemap, скорость, дубли, боты и доступность.",
    ids: [
      "site_structure",
      "tech_checks",
      "sitemap_audit",
      "ai_bot_access",
      "ai_bot_logs",
      "near_duplicate_audit",
      "bulk_site_analysis",
      "mirrors_subdomains",
      "psi_bulk",
    ],
  },
  {
    id: "neuro",
    title: "Нейро-видимость (GEO)",
    description: "Проверки упоминаний и цитирований в ответах ИИ-движков.",
    ids: ["neuro_spot_check"],
  },
  {
    id: "content",
    title: "Контент и оптимизация",
    description: "Теги, тексты, структура материалов, метатеги, темы и качество страниц.",
    ids: [
      "seo_tags",
      "seo_article",
      "geo_materials",
      "seo_metatags",
      "seo_topics",
      "copywriting_brief",
      "text_analyzer",
      "zone_relevance",
      "optimization_score",
      "speller_check",
      "languagetool_check",
      "image_cover",
    ],
  },
  {
    id: "data",
    title: "Данные и генераторы",
    description: "Работа со списками, KPI и технические файлы сайта.",
    ids: ["generators", "kpi_calculator"],
  },
] as const;

/**
 * Внешние зависимости инструмента: без них запуск упадёт или вернёт пустой
 * результат. Каталог показывает это бейджем, чтобы не было сюрпризов.
 */
export type ToolRequirement = "yandex" | "llm";

const TOOL_REQUIREMENTS: Record<string, ToolRequirement> = {
  // API Яндекса: Wordstat (Директ), Вебмастер, Метрика — OAuth в настройках проекта.
  wordstat_collect: "yandex",
  webmaster_queries: "yandex",
  index_check: "yandex",
  index_submit: "yandex",
  traffic_sync: "yandex",
  // Генерация текста через LLM — нужна настроенная модель.
  seo_article: "llm",
  geo_materials: "llm",
  seo_metatags: "llm",
  seo_topics: "llm",
  project_chat: "llm",
  content_produce: "llm",
  content_refresh: "llm",
};

export function toolRequirement(toolId: string): ToolRequirement | null {
  return TOOL_REQUIREMENTS[toolId] ?? null;
}

export const REQUIREMENT_LABELS: Record<ToolRequirement, string> = {
  yandex: "Нужен ключ Яндекса",
  llm: "Нужна LLM-модель",
};

export interface ToolCatalogGroup<T> {
  id: string;
  title: string;
  description: string;
  tools: T[];
}

export function buildToolCatalog<T extends { id: string }>(tools: readonly T[]): {
  groups: ToolCatalogGroup<T>[];
  advanced: T[];
  contextual: T[];
  hidden: T[];
} {
  const grouped = new Map<string, T>();
  for (const group of GROUP_DEFINITIONS) {
    for (const id of group.ids) {
      const tool = tools.find((item) => item.id === id);
      if (tool) grouped.set(id, tool);
    }
  }

  const groups = GROUP_DEFINITIONS.map((group) => ({
    id: group.id,
    title: group.title,
    description: group.description,
    tools: tools.filter((tool) => group.ids.includes(tool.id as never)),
  })).filter((group) => group.tools.length > 0);

  const advanced: T[] = [];
  const contextual: T[] = [];
  const hidden: T[] = [];
  for (const tool of tools) {
    if (SCENARIO_WRAPPER_IDS.has(tool.id) || SERVICE_IDS.has(tool.id)) {
      hidden.push(tool);
    } else if (PROJECT_CONTEXT_IDS.has(tool.id)) {
      contextual.push(tool);
    } else if (!grouped.has(tool.id)) {
      advanced.push(tool);
    }
  }

  return { groups, advanced, contextual, hidden };
}
