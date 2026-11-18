import { z } from "zod";

/** Валидация окружения. Fail-fast при старте web и worker (§8, §23). */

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
  CONCURRENCY_SERP_PER_ENGINE: positiveInt.default(1),
  CONCURRENCY_NEURO_PER_ENGINE: positiveInt.default(1),
  BROWSER_SESSIONS_MAX: positiveInt.default(3),
  /** Явное подтверждение шифрования тома под браузер-профили (§28.42). */
  BROWSER_VOLUME_ENCRYPTED: z
    .enum(["0", "1", "true", "false"])
    .default("false")
    .transform((value) => value === "1" || value === "true"),

  YANDEX_CLOUD_SEARCH_API_KEY: z.string().optional(),
  YANDEX_CLOUD_SEARCH_FOLDER_ID: z.string().optional(),
  YANDEX_CLOUD_WORDSTAT_API_KEY: z.string().optional(),
  YANDEX_CLOUD_WORDSTAT_FOLDER_ID: z.string().optional(),
  GOOGLE_PSI_API_KEY: z.string().optional(),

  OPENCODE_GO_BASE_URL: z.url().default("http://127.0.0.1:4096"),
  OPENCODE_GO_MODEL: z.string().default("opencode-go/default"),
  LLM_MONTHLY_BUDGET_USD: z.coerce.number().min(0).default(10),

  YANDEX_OAUTH_CLIENT_ID: z.string().optional(),
  YANDEX_OAUTH_CLIENT_SECRET: z.string().optional(),
  GOOGLE_OAUTH_CLIENT_ID: z.string().optional(),
  GOOGLE_OAUTH_CLIENT_SECRET: z.string().optional(),

  INTERNAL_WEBHOOK_SECRET: z.string().min(16).optional(),
});

export type Env = z.infer<typeof envSchema>;

export class EnvError extends Error {
  constructor(issues: string[]) {
    super(`Invalid environment:\n- ${issues.join("\n- ")}`);
    this.name = "EnvError";
  }
}

export function parseEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    throw new EnvError(
      result.error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`),
    );
  }
  return result.data;
}

export function hasCloudSearchKey(env: Env): boolean {
  return Boolean(env.YANDEX_CLOUD_SEARCH_API_KEY && env.YANDEX_CLOUD_SEARCH_FOLDER_ID);
}

export function hasCloudWordstatKey(env: Env): boolean {
  return Boolean(env.YANDEX_CLOUD_WORDSTAT_API_KEY && env.YANDEX_CLOUD_WORDSTAT_FOLDER_ID);
}
