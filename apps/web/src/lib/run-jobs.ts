import { runToolLabel } from "@/lib/tool-titles";

/**
 * Подписи шагов запуска для run detail: jobs.kind → русский ярлык.
 * Для tool_run берём titleRu инструмента из payload.toolId.
 */

const JOB_KIND_LABELS: Record<string, string> = {
  crawl: "Краул сайта",
  tool_run: "Инструмент",
  report_render: "Формирование отчёта",
  pipeline_orchestrator: "Оркестратор пайплайна",
  schedule_tick: "Тик расписания",
  project_chat: "Вопрос в чат",
  text_analysis: "Анализ текста",
  monitoring_aggregate: "Агрегат мониторинга",
  neuro_aggregate: "Нейро-агрегат",
  neuro_check: "Нейро-проверка",
  neuro_session_health: "Health-check сессий",
  parser_canary: "Canary парсеров",
  ai_bot_logs: "AI-боты в логах",
  cannibalization: "Каннибализация",
  page_drift_check: "Дрифт страниц",
  near_duplicate_audit: "Околодубли",
  image_cover: "Обложки изображений",
  cluster_by_top: "Кластеризация по ТОП",
  competitor_discovery: "Поиск конкурентов",
  competitor_semantics: "Семантика конкурентов",
  semantic_similarity: "Семантическая близость",
  serp_collect: "Сбор SERP",
  serp_position_check: "Проверка позиций",
  serp_metrics: "Метрики SERP",
  suggest_collect: "Сбор подсказок",
  wordstat_collect: "Wordstat",
  topics_generate: "Генерация тем",
  query_analysis: "Анализ запросов",
  filters_check: "Фильтры Яндекса",
  index_check: "Индексация: проверка",
  index_submit: "Индексация: отправка",
  languagetool_check: "LanguageTool",
  speller_check: "Орфография",
  psi_bulk: "PageSpeed Insights",
  mirrors_check: "Зеркала",
  subdomains_enum: "Поддомены",
  topvisor_import: "Импорт TopVisor",
  generic_import: "Импорт",
  tz_copywriting: "ТЗ копирайтинга",
  domain_fact_check: "Факты о домене",
  embedding_build: "Векторные подписи",
  evidence_gc: "Очистка evidence",
  integration_sync: "Синхронизация интеграций",
  llm_interpret: "LLM-разбор",
  checks: "Проверки",
  extra_audit: "Дополнительный аудит",
  growth_advice: "Советы по росту",
  optimization_score: "Скоринг оптимизации",
  list_ops: "Операции со списками",
  lemma: "Лемматизация",
  meta_tag_edit: "Правка мета-тегов",
  content_plan: "Контент: план",
  content_brief: "Контент: бриф",
  content_draft: "Контент: черновик",
  content_generate: "Контент: генерация",
  content_edit: "Контент: правка",
  content_fact_check: "Контент: проверка фактов",
  content_gate: "Контент: гейт",
  content_verify: "Контент: верификация",
  content_publish: "Контент: публикация",
  content_rollback: "Контент: откат",
};

export interface RunJobStep {
  id: string;
  kind: string;
  status: string;
  unitIndex: number | null;
  completeness: number | null;
  toolId: string | null;
  lastError: string | null;
}

/** Внутренние step-инструменты пайплайнов, которых нет в реестре tools. */
const STEP_TOOL_LABELS: Record<string, string> = {
  todo_build: "Сборка TO DO",
};

/** Человекочитаемое имя шага; для tool_run — название инструмента. */
export function jobStepLabel(job: RunJobStep): string {
  if (job.kind === "tool_run" && job.toolId) {
    const label = STEP_TOOL_LABELS[job.toolId] ?? runToolLabel(job.toolId);
    // Незнакомый id — показываем читаемо, а не сырой snake_case.
    return label && label !== job.toolId ? label : humanizeKey(job.toolId);
  }
  return JOB_KIND_LABELS[job.kind] ?? humanizeKey(job.kind);
}

/** camelCase/snake_case → «Camel case» для незнакомых ключей манифеста. */
export function humanizeKey(key: string): string {
  const spaced = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}
