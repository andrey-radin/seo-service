import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { parseEnv, type Env, type JobKind, type Lane } from "@seo/shared";

/**
 * Конфигурация worker-а (§6, §23): env → один снимок, без чтения process.env
 * в глубине обработчиков.
 */

export interface WorkerConfig {
  env: Env;
  lane: Lane;
  /** Версия кода: попадает в worker_heartbeats и манифест run. */
  version: string;
  /** Уникальный id процесса: попадает в jobs.locked_by. */
  workerId: string;
  pollMs: number;
  heartbeatMs: number;
  reclaimMs: number;
  shutdownGraceMs: number;
  /** Максимум одновременно взятых джоб (включая ожидающих группового лимита). */
  maxClaim: number;
  limits: Readonly<Record<string, number>>;
  defaultLimit: number;
}

export function buildLimits(env: Env): Record<string, number> {
  const limits: Record<string, number> = {
    crawl: env.CONCURRENCY_CRAWL,
    llm: env.CONCURRENCY_LLM,
    report: env.CONCURRENCY_REPORTS,
    browser: env.BROWSER_SESSIONS_MAX,
    default: Math.max(1, env.CONCURRENCY_CRAWL),
  };
  for (const engine of ["yandex", "google"]) {
    limits[`serp:${engine}`] = env.CONCURRENCY_SERP_PER_ENGINE;
  }
  for (const engine of ["yandex", "chatgpt", "perplexity", "deepseek", "qwen"]) {
    limits[`neuro:${engine}`] = env.CONCURRENCY_NEURO_PER_ENGINE;
  }
  return limits;
}

/** Группа ресурсов джобы: лимиты §6 считаются по движку/классу работы. */
export function resolveGroup(
  kind: JobKind,
  payload: Record<string, unknown>,
  lane: Lane = "service",
): string {
  const engine = typeof payload.engine === "string" ? payload.engine : "yandex";
  switch (kind) {
    case "crawl":
      return "crawl";
    case "serp_collect":
    case "serp_position_check":
      return `serp:${engine}`;
    case "neuro_check":
    case "fanout_probe":
    case "neuro_session_health":
      return `neuro:${engine}`;
    case "llm_interpret":
    case "tz_copywriting":
    case "query_analysis":
    case "text_analysis":
      return "llm";
    case "report_render":
      return "report";
    default:
      return lane === "browser" ? "browser" : "default";
  }
}

export const WORKER_VERSION = "0.0.0";

export function loadConfig(source: NodeJS.ProcessEnv = process.env): WorkerConfig {
  const env = parseEnv(source);
  const limits = buildLimits(env);
  return {
    env,
    lane: env.WORKER_LANE,
    version: WORKER_VERSION,
    workerId: `worker-${env.WORKER_LANE}-${hostname()}-${process.pid}-${randomUUID().slice(0, 8)}`,
    pollMs: env.WORKER_POLL_MS,
    heartbeatMs: env.WORKER_HEARTBEAT_MS,
    reclaimMs: env.WORKER_RECLAIM_MS,
    shutdownGraceMs: env.WORKER_SHUTDOWN_GRACE_MS,
    maxClaim: env.WORKER_MAX_CLAIM,
    limits,
    defaultLimit: 1,
  };
}

export function limitFor(config: WorkerConfig, group: string): number {
  return config.limits[group] ?? config.defaultLimit;
}
