import { ERROR_CLASSES, TOOL_COSTS } from "@seo/shared";

/** Seed-данные, применяемые идемпотентно миграцией/раннером (ТЗ §5.2, §5.9, §24). */

export const ERROR_CLASS_SEED = ERROR_CLASSES.map((entry) => ({
  code: entry.code,
  retryable: entry.retryable,
  severity: entry.severity,
  userMessageRu: entry.userMessageRu,
}));

export interface NotificationRuleSeed {
  kind: string;
  dedupWindowMinutes: number;
  severity: "info" | "warning" | "critical";
  actionRequired: boolean;
}

/** Полная матрица §24 (34 kind) + три события content release. 0 = без дедупа. */
export const NOTIFICATION_RULES_SEED: readonly NotificationRuleSeed[] = [
  { kind: "job_completed", dedupWindowMinutes: 0, severity: "info", actionRequired: false },
  { kind: "job_failed", dedupWindowMinutes: 15, severity: "critical", actionRequired: true },
  { kind: "job_dead", dedupWindowMinutes: 60, severity: "critical", actionRequired: true },
  { kind: "captcha_pause", dedupWindowMinutes: 30, severity: "critical", actionRequired: true },
  { kind: "captcha_timeout", dedupWindowMinutes: 60, severity: "warning", actionRequired: true },
  { kind: "session_login_required", dedupWindowMinutes: 30, severity: "critical", actionRequired: true },
  { kind: "session_expired", dedupWindowMinutes: 60, severity: "critical", actionRequired: true },
  { kind: "session_missing", dedupWindowMinutes: 30, severity: "critical", actionRequired: true },
  { kind: "browser_lane_offline", dedupWindowMinutes: 30, severity: "critical", actionRequired: true },
  { kind: "worker_down", dedupWindowMinutes: 15, severity: "critical", actionRequired: true },
  { kind: "token_expiring", dedupWindowMinutes: 1440, severity: "critical", actionRequired: true },
  { kind: "token_revoked", dedupWindowMinutes: 1440, severity: "critical", actionRequired: true },
  { kind: "no_rights", dedupWindowMinutes: 1440, severity: "critical", actionRequired: true },
  { kind: "credits_exhausted", dedupWindowMinutes: 720, severity: "warning", actionRequired: true },
  { kind: "credits_low", dedupWindowMinutes: 720, severity: "info", actionRequired: false },
  { kind: "provider_budget_80", dedupWindowMinutes: 720, severity: "warning", actionRequired: false },
  { kind: "provider_budget_100", dedupWindowMinutes: 720, severity: "critical", actionRequired: true },
  { kind: "llm_budget_exceeded", dedupWindowMinutes: 720, severity: "warning", actionRequired: false },
  { kind: "model_unavailable", dedupWindowMinutes: 360, severity: "warning", actionRequired: true },
  { kind: "model_drift", dedupWindowMinutes: 1440, severity: "warning", actionRequired: true },
  { kind: "backup_failed", dedupWindowMinutes: 60, severity: "critical", actionRequired: true },
  { kind: "disk_high", dedupWindowMinutes: 360, severity: "warning", actionRequired: true },
  { kind: "evidence_gc_done", dedupWindowMinutes: 1440, severity: "info", actionRequired: false },
  { kind: "evidence_missing", dedupWindowMinutes: 1440, severity: "info", actionRequired: false },
  { kind: "report_ready", dedupWindowMinutes: 0, severity: "info", actionRequired: false },
  { kind: "todo_digest_weekly", dedupWindowMinutes: 10080, severity: "info", actionRequired: false },
  { kind: "positions_drop", dedupWindowMinutes: 1440, severity: "warning", actionRequired: false },
  { kind: "traffic_drop", dedupWindowMinutes: 1440, severity: "warning", actionRequired: false },
  { kind: "discovery_complete", dedupWindowMinutes: 0, severity: "info", actionRequired: false },
  { kind: "import_done", dedupWindowMinutes: 0, severity: "info", actionRequired: false },
  { kind: "import_errors", dedupWindowMinutes: 60, severity: "warning", actionRequired: true },
  { kind: "neuro_check_done", dedupWindowMinutes: 0, severity: "info", actionRequired: false },
  { kind: "neuro_engine_unavailable", dedupWindowMinutes: 360, severity: "warning", actionRequired: true },
  { kind: "snapshot_created", dedupWindowMinutes: 0, severity: "info", actionRequired: false },
  { kind: "content.published", dedupWindowMinutes: 0, severity: "info", actionRequired: false },
  { kind: "content.rolled_back", dedupWindowMinutes: 0, severity: "warning", actionRequired: false },
  { kind: "content.publication_failed", dedupWindowMinutes: 0, severity: "critical", actionRequired: true },
  { kind: "source_unavailable", dedupWindowMinutes: 60, severity: "warning", actionRequired: false },
  { kind: "parser_drift", dedupWindowMinutes: 1440, severity: "warning", actionRequired: true },
  { kind: "neuro_visibility_drop", dedupWindowMinutes: 1440, severity: "warning", actionRequired: false },
];

export interface RegionSeed {
  engine: "yandex" | "google";
  code: string;
  nameRu: string;
  country: string;
}

/** Стартовый набор регионов; админ-редактируемый (§18.8). */
export const REGIONS_SEED: readonly RegionSeed[] = [
  { engine: "yandex", code: "213", nameRu: "Москва", country: "RU" },
  { engine: "yandex", code: "2", nameRu: "Санкт-Петербург", country: "RU" },
  { engine: "yandex", code: "65", nameRu: "Новосибирск", country: "RU" },
  { engine: "yandex", code: "54", nameRu: "Екатеринбург", country: "RU" },
  { engine: "yandex", code: "47", nameRu: "Казань", country: "RU" },
  { engine: "yandex", code: "172", nameRu: "Нижний Новгород", country: "RU" },
  { engine: "yandex", code: "225", nameRu: "Россия", country: "RU" },
  { engine: "google", code: "1011969", nameRu: "Москва", country: "RU" },
  { engine: "google", code: "1011996", nameRu: "Санкт-Петербург", country: "RU" },
  { engine: "google", code: "2643", nameRu: "Россия", country: "RU" },
];

export const INTENT_MARKERS_SEED = {
  informational: ["как", "что", "почему", "зачем", "инструкция", "пример", "своими руками"],
  commercial: ["купить", "цена", "заказать", "стоимость", "доставка", "оптом", "в наличии"],
  navigational: ["официальный сайт", "личный кабинет", "вход", "скачать"],
  transactional: ["записаться", "оформить", "подключить", "рассчитать"],
} as const;

export const COMMERCIAL_SIGNALS_SEED = [
  "купить",
  "цена",
  "стоимость",
  "заказать",
  "оплата",
  "доставка",
  "гарантия",
  "скидка",
  "акция",
  "оптом",
] as const;

export const AGGREGATOR_DOMAINS_SEED = [
  "avito.ru",
  "ozon.ru",
  "wildberries.ru",
  "market.yandex.ru",
  "sbermegamarket.ru",
  "dns-shop.ru",
  "citilink.ru",
  "mvideo.ru",
  "leroymerlin.ru",
  "vseinstrumenti.ru",
] as const;

/** Community ai-robots.txt — стартовый набор (§18.10, патч v3.8.1 §7.2: расширен). */
export const AI_BOTS_SEED = [
  "GPTBot",
  "OAI-SearchBot",
  "ChatGPT-User",
  "ClaudeBot",
  "Claude-Web",
  "claude-bot",
  "anthropic-ai",
  "PerplexityBot",
  "Google-Extended",
  "Applebot-Extended",
  "Amazonbot",
  "Bytespider",
  "CCBot",
  "Omgilibot",
  "FacebookBot",
  "Meta-ExternalAgent",
  "YandexGPT",
  "YandexAdditional",
  "Yandex-Neuro",
  "GigaChat",
  "SberBot",
] as const;

/** Синонимы колонок TopVisor (RU/EN) для автопредложения маппинга (§12.3). */
export const TOPVISOR_COLUMN_SYNONYMS_SEED = {
  phrase: ["запрос", "ключевое слово", "ключевая фраза", "фраза", "query", "keyword", "keywords"],
  position: ["позиция", "позиция сайта", "position", "rank", "позиция в выдаче"],
  date: ["дата", "date", "дата снятия", "checked_at"],
  engine: ["движок", "поисковая система", "engine", "search engine", "пс"],
  region: ["регион", "region", "город", "geo"],
  device: ["устройство", "device", "тип устройства"],
  url: ["url", "ссылка", "адрес страницы", "url продвижения", "landing page"],
  frequency: ["частотность", "частота", "frequency", "wordstat", "показы"],
  frequency_type: ["тип частотности", "freq type", "тип частоты"],
  top_url: ["топ url", "top url", "выдача", "topvisor top"],
  iks: ["икс", "iks", "индекс качества сайта"],
} as const;

/** §17.17 + §17.18–17.19, версия 1.0.0. Меняется только новой версией, не молча (§28.22). */
export const SCORING_CONFIG_V1 = {
  version: "1.0.0",
  penalties: {
    severityWeights: { critical: 30, warning: 10, info: 2 },
    targetCoverageDefault: 0.1,
  },
  aeoWeights: {
    schema: 20,
    qa_answer_ready: 20,
    citability_attribution: 15,
    entity_clarity: 15,
    ai_bot_access: 15,
    factual_density: 15,
  },
  geoWeights: {
    llms_txt: 20,
    ai_bot_access: 20,
    schema: 15,
    answer_ready: 15,
    citation: 15,
    entities: 15,
  },
  neuroWeights: {
    mention_rate: 30,
    citation_rate: 30,
    avg_source_position: 20,
    competitor_sov: 20,
  },
  thresholds: {
    titleMinPx: 200,
    titleMaxPx: 580,
    descriptionMinPx: 400,
    descriptionMaxPx: 990,
    waterMax: 65,
    nauseaMax: 8,
    academicNauseaMax: 3,
    spamMax: 60,
    geoOverlapGeo: 0.3,
    geoOverlapWeak: 0.7,
    llmsTxtMaxBytes: 100_000,
  },
  ruleImpact: {
    default: { impact: 5, effort: 3 },
  },
} as const;

/** §14: стоимости в кредитах. Источник — @seo/shared/pricing. */
export const TOOL_COSTS_SEED = TOOL_COSTS;
