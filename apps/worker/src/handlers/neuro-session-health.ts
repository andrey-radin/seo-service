import {
  type NeuroEngine,
  type NeuroTransport,
} from "@seo/neuro";
import { JobError } from "@seo/shared";
import { neuroTransportFromEnv } from "../browser/neuro-transport";
import type { DomainStore } from "./store";
import type { HandlerResult, JobContext, JobHandler } from "./types";

/**
 * F-T2-19 §13.2 «Нейро-сессии: проверка живучести».
 *
 * Browser-lane: открывает точку входа движка в профиле сессии и смотрит, не
 * логин-стена ли это. Промпт не отправляется — это не проверка ответа, кредитов
 * не тратит.
 *
 * Честность (§28.8): если транспорт недоступен (нет `playwright-core`), статус
 * сессии **не меняется** — инфраструктурный отказ не повод объявлять рабочую
 * сессию сломанной. Меняем статус только по фактическому ответу движка.
 */

export const NEURO_SESSION_HEALTH_LIMITS = {
  /** Ожидание точки входа. */
  timeoutMs: 60_000,
} as const;

export interface NeuroSessionHealthHandlerOptions {
  transport?: NeuroTransport;
  now?: () => Date;
  timeoutMs?: number;
}

export type NeuroProbeOutcome =
  | "ok"
  | "login_required"
  | "captcha"
  | "unavailable"
  | "no_answer"
  | "skipped";

export interface NeuroSessionHealthEntry {
  sessionId: string;
  engine: NeuroEngine | null;
  scope: "project" | "workspace";
  before: string;
  after: string;
  outcome: NeuroProbeOutcome;
  reason: string | null;
}

export interface NeuroSessionHealthReport {
  checkedAt: string;
  projectId: string | null;
  entries: NeuroSessionHealthEntry[];
  checked: number;
  ok: number;
  notes: string[];
}

function payloadString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function payloadEngines(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.length > 0);
}

function isNeuroEngine(value: string | null): value is NeuroEngine {
  return (
    value === "yandex" ||
    value === "google" ||
    value === "chatgpt" ||
    value === "perplexity" ||
    value === "deepseek" ||
    value === "qwen"
  );
}

export function createNeuroSessionHealthHandler(
  store: DomainStore,
  options: NeuroSessionHealthHandlerOptions = {},
): JobHandler {
  return {
    id: "neuro_session_health",
    kinds: ["neuro_session_health"],

    async handle(ctx: JobContext): Promise<HandlerResult> {
      if (ctx.job.lane !== "browser") {
        throw new JobError(
          "engine_unavailable",
          "neuro_session_health: живой профиль доступен только в browser-lane (§28.28)",
        );
      }

      const projectId = payloadString(ctx.job.payload.projectId);
      const engines = payloadEngines(ctx.job.payload.engines);
      const now = options.now ?? (() => new Date());
      const timeoutMs = options.timeoutMs ?? NEURO_SESSION_HEALTH_LIMITS.timeoutMs;
      const transport = options.transport ?? neuroTransportFromEnv(ctx.env).transport;

      const sessions = (await store.listNeuroSessions(projectId)).filter(
        (session) => engines.length === 0 || (session.engine !== null && engines.includes(session.engine)),
      );

      const entries: NeuroSessionHealthEntry[] = [];
      const notes: string[] = [];
      let ok = 0;
      let checked = 0;

      if (sessions.length === 0) {
        notes.push("нейро-сессий нет — проверять нечего (§13.2)");
      }

      if (typeof transport.probe !== "function") {
        notes.push(
          `транспорт ${transport.id} не умеет проверять сессии — статусы не менялись, а не «всё сломалось»`,
        );
      }

      for (const session of sessions) {
        if (ctx.signal.aborted) {
          throw new JobError("cancelled", "neuro_session_health aborted");
        }

        const engine = isNeuroEngine(session.engine) ? session.engine : null;
        const scope: "project" | "workspace" = session.projectId === null ? "workspace" : "project";
        const base: NeuroSessionHealthEntry = {
          sessionId: session.id,
          engine,
          scope,
          before: session.status,
          after: session.status,
          outcome: "skipped",
          reason: null,
        };

        if (typeof transport.probe !== "function") {
          entries.push(base);
          continue;
        }
        if (engine === null) {
          base.reason = "у сессии не указан нейро-движок";
          entries.push(base);
          continue;
        }
        if (transport.id === "unavailable") {
          // Нет браузерного транспорта: не выдаём инфраструктурный отказ за
          // «сессия не работает» — статус остаётся прежним.
          base.outcome = "unavailable";
          base.reason = "браузерный транспорт не подключён";
          notes.push(
            "транспорт недоступен — статусы сессий не менялись (это отказ окружения, а не сессии)",
          );
          entries.push(base);
          continue;
        }

        checked += 1;
        const probed = await transport.probe({
          engine,
          profilePath: session.profilePath,
          timeoutMs,
        });

        if (probed.ok) {
          ok += 1;
          await store.markSessionStatus(session.id, "active");
          base.after = "active";
          base.outcome = "ok";
          entries.push(base);
          continue;
        }

        base.outcome = probed.status;
        base.reason = probed.reason;

        if (probed.status === "login_required" || probed.status === "captcha") {
          await store.markSessionStatus(session.id, probed.status, probed.reason);
          base.after = probed.status;
        } else {
          // `unavailable`/`no_answer` — проблема транспорта или разметки, а не
          // доказанный выход из аккаунта. Статус не понижаем.
          notes.push(
            `${engine}: проверка не удалась (${probed.status}) — статус сессии не менялся`,
          );
        }
        entries.push(base);
      }

      const changed = entries.filter((entry) => entry.after !== entry.before);
      if (changed.length > 0) {
        notes.push(
          `статусы изменены: ${changed
            .map((entry) => `${entry.engine ?? "?"}: ${entry.before} → ${entry.after}`)
            .join(", ")}`,
        );
      }
      notes.push("health-check открывает точку входа без отправки промпта — это не проверка ответа");

      const report: NeuroSessionHealthReport = {
        checkedAt: now().toISOString(),
        projectId,
        entries,
        checked,
        ok,
        notes,
      };

      await store.updateRunManifest(ctx.job.runId, { neuroSessionHealth: report });

      ctx.log.info("neuro_session_health finished", {
        projectId,
        sessions: sessions.length,
        checked,
        ok,
        changed: changed.length,
      });

      return { completeness: checked === 0 ? 1 : Math.round((ok / checked) * 10_000) / 10_000 };
    },
  };
}
