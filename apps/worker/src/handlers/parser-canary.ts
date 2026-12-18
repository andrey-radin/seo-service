import {
  CANARY_QUERY,
  DRIFT_THRESHOLD_PERCENT,
  compareStructure,
  type AnswerStructure,
  type NeuroEngine,
  type NeuroTransport,
} from "@seo/neuro";
import { JobError } from "@seo/shared";
import { emitRunNotification } from "./run-notify";
import type { DomainStore } from "./store";
import type { HandlerResult, JobContext, JobHandler } from "./types";

/**
 * Патч v3.8.1 §4: ежедневный canary парсеров ИИ.
 *
 * Один эталонный запрос (CANARY_QUERY — «столица Франции») отправляется на
 * каждом движке. Структура ответа (источники, длина, блоки) сравнивается с
 * golden-фикстурой: отклонение более DRIFT_THRESHOLD_PERCENT помечает парсер
 * `drifted` в `neuro_engine_health` — новые проверки движка ставятся на паузу
 * с уведомлением разработчику, чтобы не засорять базу некорректными данными.
 *
 * Browser-lane (§28.28): как neuro_check — только через реальные сессии.
 */

export const PARSER_CANARY_LIMITS = {
  /** Таймаут ожидания ответа canary-запроса. */
  timeoutMs: 120_000,
} as const;

export interface ParserCanaryHandlerOptions {
  transport?: NeuroTransport;
  now?: () => Date;
  timeoutMs?: number;
  /** Инъекция структуры ответа (тесты); иначе строится из snapshot. */
  structureFor?: (engine: NeuroEngine, snapshotText: string, links: number) => AnswerStructure;
}

export interface ParserCanaryEntry {
  engine: NeuroEngine;
  outcome: "ok" | "drifted" | "login_required" | "captcha" | "unavailable" | "no_answer";
  driftPercent: number | null;
  /** Отклонившиеся признаки: имя → [golden, current]. */
  deviations: Record<string, [number, number]>;
  /** Статус в neuro_engine_health после canary. */
  healthStatus: "ok" | "drifted" | "unchanged";
  reason: string | null;
}

export interface ParserCanaryReport {
  checkedAt: string;
  query: string;
  engines: NeuroEngine[];
  entries: ParserCanaryEntry[];
  drifted: NeuroEngine[];
  notes: string[];
}

function payloadEngines(value: unknown): NeuroEngine[] | null {
  if (!Array.isArray(value)) return null;
  return value.filter(
    (item): item is NeuroEngine =>
      typeof item === "string" &&
      [
        "yandex",
        "alisa",
        "google",
        "gemini",
        "chatgpt",
        "claude",
        "perplexity",
        "deepseek",
        "qwen",
        "gigachat",
      ].includes(item),
  );
}

/** Структура ответа из snapshot: признаки считаются по тексту и ссылкам. */
function defaultStructure(
  _engine: NeuroEngine,
  snapshotText: string,
  linkCount: number,
): AnswerStructure {
  const text = snapshotText.trim();
  const blocks = text.split(/\n{2,}/).filter((block) => block.trim().length > 0);
  return {
    hasAnswer: text.length > 0,
    hasSources: linkCount > 0,
    sourceCount: linkCount,
    answerLength: text.length,
    blockCount: blocks.length,
  };
}

export function createParserCanaryHandler(
  store: DomainStore,
  options: ParserCanaryHandlerOptions = {},
): JobHandler {
  return {
    id: "parser_canary",
    kinds: ["parser_canary"],

    async handle(ctx: JobContext): Promise<HandlerResult> {
      if (ctx.job.lane !== "browser") {
        throw new JobError(
          "engine_unavailable",
          "parser_canary: canary идёт через реальные сессии движков — запустите в browser-lane (§28.28)",
        );
      }

      const requested = payloadEngines(ctx.job.payload.engines);
      const now = options.now ?? (() => new Date());
      const timeoutMs = options.timeoutMs ?? PARSER_CANARY_LIMITS.timeoutMs;
      const transport = options.transport ?? undefined;
      if (transport === undefined) {
        throw new JobError(
          "engine_unavailable",
          "parser_canary: браузерный транспорт недоступен (Playwright не установлен)",
        );
      }

      const profiles = await store.listNeuroSessions(null);
      const knownEngines = new Set(
        profiles.map((session) => session.engine).filter((engine): engine is NeuroEngine => engine !== null),
      );
      // Запрошенные движки (или все с сессиями), у которых парсер не drifted.
      const engines = (requested ?? [...knownEngines]).filter(
        (engine) => knownEngines.has(engine) || (requested !== null && requested.includes(engine)),
      );

      const entries: ParserCanaryEntry[] = [];
      const notes: string[] = [];
      const drifted: NeuroEngine[] = [];

      for (const engine of engines) {
        if (ctx.signal.aborted) {
          throw new JobError("cancelled", "parser_canary aborted");
        }

        const session = profiles.find(
          (row) => row.engine === engine && row.status === "active",
        );
        if (session === undefined) {
          entries.push({
            engine,
            outcome: "unavailable",
            driftPercent: null,
            deviations: {},
            healthStatus: "unchanged",
            reason: "нет активной сессии движка (§13.2) — canary пропущен",
          });
          continue;
        }
        if (typeof transport.ask !== "function") {
          entries.push({
            engine,
            outcome: "unavailable",
            driftPercent: null,
            deviations: {},
            healthStatus: "unchanged",
            reason: `транспорт ${transport.id} не поддерживает ask`,
          });
          continue;
        }

        const asked = await transport.ask({
          engine,
          prompt: CANARY_QUERY,
          region: null,
          language: "ru",
          profilePath: session.profilePath,
          timeoutMs,
        });

        if (!asked.ok) {
          // login/captcha — состояние сессии, не drift: не трогаем health.
          entries.push({
            engine,
            outcome: asked.status,
            driftPercent: null,
            deviations: {},
            healthStatus: "unchanged",
            reason: asked.reason,
          });
          continue;
        }

        const structure =
          options.structureFor?.(engine, asked.snapshot.text, asked.snapshot.links.length) ??
          defaultStructure(engine, asked.snapshot.text, asked.snapshot.links.length);
        const diff = compareStructure(engine, structure);

        if (diff.drifted) {
          await store.upsertNeuroEngineHealth({
            engine,
            status: "drifted",
            reason: `DOM изменён: отклонение ${diff.driftPercent}% > ${DRIFT_THRESHOLD_PERCENT}% — требуется обновление селекторов парсера`,
            driftPercent: diff.driftPercent,
            lastCanaryAt: now(),
          });
          drifted.push(engine);
          entries.push({
            engine,
            outcome: "drifted",
            driftPercent: diff.driftPercent,
            deviations: diff.deviations,
            healthStatus: "drifted",
            reason: null,
          });
          notes.push(
            `${engine}: drift ${diff.driftPercent}% — новые проверки движка на паузе до обновления парсера`,
          );
        } else {
          await store.upsertNeuroEngineHealth({
            engine,
            status: "ok",
            reason: null,
            driftPercent: diff.driftPercent,
            lastCanaryAt: now(),
          });
          entries.push({
            engine,
            outcome: "ok",
            driftPercent: diff.driftPercent,
            deviations: {},
            healthStatus: "ok",
            reason: null,
          });
        }
      }

      if (engines.length === 0) {
        notes.push("нет сессий нейро-движков — canary не выполнялся (запустите neuro_check для создания)");
      }

      const report: ParserCanaryReport = {
        checkedAt: now().toISOString(),
        query: CANARY_QUERY,
        engines,
        entries,
        drifted,
        notes,
      };
      await store.updateRunManifest(ctx.job.runId, { parserCanary: report });

      ctx.log.info("parser_canary finished", {
        engines: engines.length,
        drifted: drifted.length,
      });

      if (drifted.length > 0) {
        await emitRunNotification(ctx, store, {
          kind: "parser_drift",
          severity: "warning",
          titleRu: "Дрейф селекторов нейро-парсеров",
          bodyRu: `DOM изменился: ${drifted.join(", ")}. Новые проверки движков на паузе до обновления селекторов.`
            .slice(0, 2_000),
          entityType: "run",
          entityId: ctx.job.runId,
          actionRequired: true,
        });
      }

      const okCount = entries.filter((entry) => entry.outcome === "ok").length;
      return { completeness: entries.length === 0 ? 1 : Math.round((okCount / entries.length) * 10_000) / 10_000 };
    },
  };
}
