import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";

/** Валидация окружения. Fail-fast при старте web и worker (§8, §23). */

/** Deployment credentials must stay in the migration/deployment process only. */
export const DEPLOYMENT_ONLY_ENV_KEYS = [
  "MIGRATION_DATABASE_URL",
  "DEPLOYMENT_ADMIN_DATABASE_URL",
  "BACKUP_DATABASE_URL",
  "PREFLIGHT_DATABASE_URL",
] as const;

export interface LoadDotEnvOptions {
  omit?: readonly string[];
}

/**
 * Загружает .env-файлы до валидации окружения, не перетирая уже заданные
 * переменные (приоритет у реального окружения). Возвращает загруженные пути.
 */
export function loadDotEnv(paths: readonly string[], options: LoadDotEnvOptions = {}): string[] {
  const omitted = new Set(options.omit);
  const loaded: string[] = [];
  for (const path of paths) {
    if (!existsSync(path)) continue;
    const text = readFileSync(path, "utf8");
    for (const line of text.split(/\r?\n/)) {
      const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
      if (!match) continue;
      const key = match[1]!;
      if (omitted.has(key) || process.env[key] !== undefined) continue;
      let value = match[2]!.trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      process.env[key] = value;
    }
    loaded.push(path);
  }
  return loaded;
}

/** Web/worker share a root .env with deployment tooling, but never inherit its privileged URLs. */
export function loadRuntimeDotEnv(paths: readonly string[]): string[] {
  return loadDotEnv(paths, { omit: DEPLOYMENT_ONLY_ENV_KEYS });
}

/** Кандидаты .env для процесса, запущенного из каталога пакета/приложения. */
export function defaultDotEnvPaths(cwd = process.cwd()): string[] {
  return [resolve(cwd, ".env"), resolve(cwd, "../../.env"), resolve(cwd, "../.env")];
}

const positiveInt = z.coerce.number().int().positive();

export const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  APP_URL: z.url().default("http://localhost:3000"),
  DATABASE_URL: z.string().min(1),

  MASTER_KEY_PATH: z.string().min(1).default("infra/keys/master.key"),
  MASTER_KEY_VERSION: positiveInt.default(1),

  ADMIN_EMAIL: z.email().optional(),
  SETUP_CODE: z.string().min(8).optional(),
  BETTER_AUTH_SECRET: z.string().min(32).optional(),
  /** Доп. origin'ы для cookie/CSRF (через запятую): LAN-адреса, домен. */
  AUTH_TRUSTED_ORIGINS: z.string().optional(),

  EVIDENCE_DIR: z.string().min(1).default("./data/evidence"),
  REPORTS_DIR: z.string().min(1).default("./data/reports"),
  UPLOAD_DIR: z.string().min(1).default("./data/uploads"),
  PROFILE_DIR: z.string().min(1).default("./data/profiles"),
  BACKUP_DIR: z.string().min(1).default("./data/backups"),

  WORKER_LANE: z.enum(["service", "browser"]).default("service"),
  WORKER_POLL_MS: positiveInt.default(1000),
  WORKER_HEARTBEAT_MS: positiveInt.default(30_000),
  WORKER_RECLAIM_MS: positiveInt.default(60_000),
  WORKER_SHUTDOWN_GRACE_MS: positiveInt.default(30_000),
  WORKER_MAX_CLAIM: positiveInt.max(64).default(8),
  JOB_INSERT_CHUNK_SIZE: positiveInt.max(1000).default(1000),
  JOB_STALE_LOCK_MINUTES: positiveInt.default(10),
  CONCURRENCY_CRAWL: positiveInt.default(2),
  CONCURRENCY_LLM: positiveInt.default(2),
  CONCURRENCY_REPORTS: positiveInt.default(2),

  /** Краулер (§11.2): вежливость, лимиты тела/глубины/таймаута. */
  CRAWL_USER_AGENT: z.string().min(1).default("seo-service-crawler/0.1"),
  CRAWL_MAX_DEPTH: positiveInt.max(50).default(5),
  CRAWL_TIMEOUT_MS: positiveInt.default(20_000),
  CRAWL_MAX_BYTES: positiveInt.default(2 * 1024 * 1024),
  CONCURRENCY_SERP_PER_ENGINE: positiveInt.default(1),
  CONCURRENCY_NEURO_PER_ENGINE: positiveInt.default(1),
  /**
   * GAP-02 / §11.1: browser-метод SERP (Playwright, бесплатно, с капчей).
   * По умолчанию выключен: без Chrome/Edge на машине включение даст падение
   * каждой serp-джобы, а capability-флаг обязан честно отражать реальность.
   */
  SERP_BROWSER_ENABLED: z
    .enum(["0", "1", "true", "false"])
    .default("false")
    .transform((value) => value === "1" || value === "true"),
  /** Пауза между браузерными запросами выдачи, мс (защита от бана). */
  SERP_PACING_MS: positiveInt.default(3_000),
  BROWSER_SESSIONS_MAX: positiveInt.default(3),
  /**
   * Нейро-сессии (docs/specs/neuro-sessions.md): прокси для browser-транспорта
   * (`http://user:pass@host:port` или `socks5://...`), ключ 2captcha для
   * fallback-решения SmartCaptcha и выключатель авто-прогрева профилей.
   */
  NEURO_BROWSER_PROXY: z.string().optional(),
  TWOCAPTCHA_API_KEY: z.string().optional(),
  NEURO_WARMUP: z
    .enum(["0", "1", "true", "false"])
    .default("true")
    .transform((value) => value === "1" || value === "true"),
  /** Явное подтверждение шифрования тома под браузер-профили (§28.42). */
  BROWSER_VOLUME_ENCRYPTED: z
    .enum(["0", "1", "true", "false"])
    .default("false")
    .transform((value) => value === "1" || value === "true"),

  /** AI Studio Search API v2: API-ключ (`ClientID:ClientSecret` или секрет ключа). */
  YANDEX_SEARCH_API_KEY: z.string().optional(),
  /** Не обязательно для `web/search`: без folderId эндпоинт работает как обычный веб-поиск. */
  YANDEX_FOLDER_ID: z.string().optional(),
  YANDEX_CLOUD_SEARCH_API_KEY: z.string().optional(),
  YANDEX_CLOUD_SEARCH_FOLDER_ID: z.string().optional(),
  YANDEX_CLOUD_WORDSTAT_API_KEY: z.string().optional(),
  YANDEX_CLOUD_WORDSTAT_FOLDER_ID: z.string().optional(),
  GOOGLE_PSI_API_KEY: z.string().optional(),
  /**
   * LanguageTool (F-T3-05): база API проверки орфографии и стиля.
   * По умолчанию публичный `https://api.languagetool.org/v2`; если он недоступен
   * из сети оператора, поднимают self-hosted экземпляр и указывают его адрес.
   */
  LANGUAGETOOL_BASE_URL: z.string().optional(),
  /** Ключ премиум-аккаунта LanguageTool (self-hosted не требует). */
  LANGUAGETOOL_API_KEY: z.string().optional(),
  /** F-T2-05: OAuth-токены индексации (пока без OAuth-flow, §10.9). */
  GSC_ACCESS_TOKEN: z.string().optional(),
  /** Refresh-токен Google OAuth: воркер сам обновляет access-токен по истечении. */
  GSC_REFRESH_TOKEN: z.string().optional(),
  GSC_SITE_URL: z.string().optional(),
  YANDEX_WEBMASTER_TOKEN: z.string().optional(),
  YANDEX_WEBMASTER_USER_ID: z.string().optional(),
  YANDEX_WEBMASTER_HOST_ID: z.string().optional(),
  /** Yandex.Metrika (F-T1-18): OAuth-токен и номер счётчика. */
  METRIKA_OAUTH_TOKEN: z.string().optional(),
  METRIKA_COUNTER_ID: z.string().optional(),
  /** F-T3-02: local (feature hashing) или OpenAI-совместимый /embeddings. */
  EMBEDDING_PROVIDER: z.enum(["local", "openai"]).default("local"),
  EMBEDDING_BASE_URL: z.string().optional(),
  EMBEDDING_API_KEY: z.string().optional(),
  EMBEDDING_MODEL: z.string().optional(),
  EMBEDDING_DIMENSIONS: z.coerce.number().int().min(64).max(4096).default(256),
  /** semantic_similarity: порог cosine для semantic_near_duplicate (default 0.85). */
  SEMANTIC_SIMILARITY_THRESHOLD: z.coerce.number().min(0.5).max(1).default(0.85),
  /** Ключ IndexNow; key-файл обязан лежать на целевом домене (§10.6). */
  INDEXNOW_KEY: z.string().optional(),

  OPENCODE_GO_BASE_URL: z.url().default("http://127.0.0.1:4096"),
  OPENCODE_GO_MODEL: z.string().default("opencode-go/default"),
  LLM_MONTHLY_BUDGET_USD: z.coerce.number().min(0).default(10),

  /**
   * Адаптер A (§9.5): любой [OI]-совместимый inference API. При наличии
   * LLM_BASE_URL используется он, иначе — OpenCode Go (адаптер B).
   */
  LLM_BASE_URL: z.url().optional(),
  LLM_MODEL: z.string().optional(),
  LLM_API_KEY: z.string().optional(),
  LLM_TIMEOUT_MS: positiveInt.default(60_000),
  LLM_PRICE_INPUT_PER_1M: z.coerce.number().min(0).default(0),
  LLM_PRICE_OUTPUT_PER_1M: z.coerce.number().min(0).default(0),
  LLM_SUPPORTS_JSON_SCHEMA: z
    .enum(["0", "1", "true", "false"])
    .default("false")
    .transform((value) => value === "1" || value === "true"),
  LLM_SESSION_ID: z.string().optional(),

  /** F6: включает RLS на web/worker через `app.workspace_id` GUC (единый workspace-стенд). */
  APP_WORKSPACE_ID: z.string().optional(),
  YANDEX_OAUTH_CLIENT_ID: z.string().optional(),
  YANDEX_OAUTH_CLIENT_SECRET: z.string().optional(),
  GOOGLE_OAUTH_CLIENT_ID: z.string().optional(),
  GOOGLE_OAUTH_CLIENT_SECRET: z.string().optional(),

  INTERNAL_WEBHOOK_SECRET: z.string().min(16).optional(),

  /** Внешние каналы уведомлений (глобальные для инсталляции). */
  TELEGRAM_BOT_TOKEN: z.string().optional(),
  TELEGRAM_CHAT_ID: z.string().optional(),
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
  SMTP_SECURE: z
    .enum(["0", "1", "true", "false"])
    .default("false")
    .transform((value) => value === "1" || value === "true"),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  SMTP_FROM: z.string().optional(),
  SMTP_TO: z.string().optional(),
});

export type Env = z.infer<typeof envSchema>;

export class EnvError extends Error {
  constructor(issues: string[]) {
    super(`Invalid environment:\n- ${issues.join("\n- ")}`);
    this.name = "EnvError";
  }
}

export function parseEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const leakedDeploymentKeys = DEPLOYMENT_ONLY_ENV_KEYS.filter((key) => source[key] !== undefined);
  if (leakedDeploymentKeys.length > 0) {
    throw new EnvError(leakedDeploymentKeys.map(
      (key) => `${key}: deployment-only credential is not allowed in the web/worker runtime`,
    ));
  }
  const result = envSchema.safeParse(source);
  if (!result.success) {
    throw new EnvError(
      result.error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`),
    );
  }
  return result.data;
}

export function hasCloudSearchKey(env: Env): boolean {
  return Boolean(
    env.YANDEX_SEARCH_API_KEY ||
      (env.YANDEX_CLOUD_SEARCH_API_KEY && env.YANDEX_CLOUD_SEARCH_FOLDER_ID),
  );
}

export function hasCloudWordstatKey(env: Env): boolean {
  return Boolean(env.YANDEX_CLOUD_WORDSTAT_API_KEY && env.YANDEX_CLOUD_WORDSTAT_FOLDER_ID);
}

/**
 * GAP-02: доступен ли SERP через браузер (browser-lane + Playwright на машине).
 * Используется при постановке run как `browserSerpAvailable`, чтобы Google и
 * method=browser честно падали в `no_method_available`, а не в пустую выдачу.
 */
export function hasBrowserSerp(env: Env): boolean {
  return env.SERP_BROWSER_ENABLED;
}
