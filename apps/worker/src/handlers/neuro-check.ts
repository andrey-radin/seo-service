import {
  NEURO_LIMITS,
  NEURO_PROFILES,
  createPlaywrightTransport,
  heuristicCitationQuality,
  isUsablePrompt,
  parseNeuroAnswer,
  summarizeSpot,
  type NeuroCheckStatus,
  type NeuroEngine,
  type NeuroTransport,
  type SpotCheckRow,
  type SpotSummary,
} from "@seo/neuro";
import type { AiCheckRecord, AiCheckSource, NeuroPromptRow, NeuroPromptSetRow } from "@seo/db";
import { JobError } from "@seo/shared";
import {
  createNeuroEvidenceSinkFromDir,
  type NeuroEvidenceRefs,
  type NeuroEvidenceSink,
} from "../evidence/neuro";
import type { DomainStore } from "./store";
import type { HandlerResult, JobContext, JobHandler } from "./types";

/**
 * F-T2-18 §13 «Нейро-проверка (spot-check)».
 *
 * Разовая проверка появляемости сайта/бренда в нейроответах. Только browser-lane
 * (§28.28): каждый запрос — живая сессия из `browser_sessions`, прокси не
 * используются (§28.15).
 *
 * Ничего не выдумывается (§28.8): нет сессии — `session_missing`, движок отдал
 * логин-стену — `login_required`, капчу — `captcha`, пустой контейнер —
 * `no_answer`. Такие проверки пишутся в `ai_checks`, но в знаменатель метрик не
 * входят (§13.5).
 */

export const NEURO_CHECK_LIMITS = {
  /** §13.4: ≤20 промптов на движок за запуск. */
  maxPromptsPerEngine: NEURO_LIMITS.maxPromptsPerRun,
  /** Сколько промптов набора читать, чтобы честно посчитать «сколько не влезло». */
  maxSetPrompts: 1000,
  /** §13.4: pacing 20–60 с, растёт при отказах. */
  pacingMinMs: NEURO_LIMITS.pacingMinMs,
  pacingMaxMs: NEURO_LIMITS.pacingMaxMs,
  /** Ожидание ответа одного движка. */
  timeoutMs: 90_000,
  /** Имя набора для разового списка промптов. */
  adHocSetName: "ad-hoc",
} as const;

export interface NeuroHandlerOptions {
  /** Браузерный транспорт; по умолчанию Playwright из пакета. */
  transport?: NeuroTransport;
  /** Синк evidence; по умолчанию CAS в `env.EVIDENCE_DIR`. */
  evidence?: NeuroEvidenceSink;
  evidenceDir?: string;
  /** Пауза между запросами (в тестах — no-op). */
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
  pacingMinMs?: number;
  pacingMaxMs?: number;
  timeoutMs?: number;
  maxPromptsPerEngine?: number;
}

export interface NeuroCheckEntry {
  engine: NeuroEngine;
  prompt: string;
  status: NeuroCheckStatus;
  reason: string | null;
  brandMentions: number;
  competitorMentions: Record<string, number>;
  sources: number;
  siteCited: boolean;
  siteSourcePosition: number | null;
  fanoutQueries: string[];
  answerRef: string | null;
  screenshotRef: string | null;
}

export interface NeuroSessionReport {
  engine: NeuroEngine;
  sessionId: string;
  scope: "project" | "workspace";
  status: string;
}

export interface NeuroCheckReport {
  checkedAt: string;
  projectId: string;
  setId: string;
  setName: string;
  brand: string;
  domain: string;
  region: string | null;
  language: string;
  engines: NeuroEngine[];
  prompts: number;
  entries: NeuroCheckEntry[];
  summary: SpotSummary;
  sessions: NeuroSessionReport[];
  missingSessions: NeuroEngine[];
  notes: string[];
  limits: {
    maxPromptsPerEngine: number;
    pacingMinMs: number;
    pacingMaxMs: number;
    timeoutMs: number;
  };
}

const ENGINE_SET = new Set<string>(Object.keys(NEURO_PROFILES));

function isEngine(value: unknown): value is NeuroEngine {
  return typeof value === "string" && ENGINE_SET.has(value);
}

function payloadEngines(payload: Record<string, unknown>): NeuroEngine[] {
  const seen = new Set<NeuroEngine>();
  // `engine` — движок unit-джобы (один на unit, для группировки очереди),
  // `engines` — список из payload инструмента. Оба варианта валидны.
  if (isEngine(payload.engine)) seen.add(payload.engine);
  if (Array.isArray(payload.engines)) {
    for (const item of payload.engines) {
      if (isEngine(item)) seen.add(item);
    }
  }
  return [...seen];
}

function payloadPrompts(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const prompts: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const text = item.trim();
    if (!isUsablePrompt(text) || seen.has(text)) continue;
    seen.add(text);
    prompts.push(text);
  }
  return prompts;
}

function payloadString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function payloadStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

function aborted(): JobError {
  return new JobError("cancelled", "neuro_check aborted");
}

function toAiSources(sources: readonly { url: string; domain: string | null; title: string | null; position: number }[]): AiCheckSource[] {
  const result: AiCheckSource[] = [];
  for (const source of sources) {
    if (source.domain === null) continue;
    result.push({
      url: source.url,
      domain: source.domain,
      ...(source.title === null ? {} : { title: source.title }),
      position: source.position,
    });
  }
  return result;
}

interface PromptSetContext {
  set: NeuroPromptSetRow;
  prompts: NeuroPromptRow[];
  /** Бренд не задан набором — считаем по домену и честно помечаем. */
  brandFromDomain: boolean;
}

async function resolvePromptSet(
  store: DomainStore,
  payload: Record<string, unknown>,
  projectId: string,
): Promise<PromptSetContext> {
  const promptSetId = payloadString(payload.promptSetId);
  if (promptSetId !== null) {
    const set = await store.getNeuroPromptSet(promptSetId);
    if (set === null) {
      throw new JobError("validation", "neuro_check: набор промптов не найден");
    }
    if (set.projectId !== projectId) {
      throw new JobError("validation", "neuro_check: набор промптов принадлежит другому проекту");
    }
    const prompts = await store.listNeuroPrompts(set.id, NEURO_CHECK_LIMITS.maxSetPrompts);
    return { set, prompts, brandFromDomain: false };
  }

  const brand = payloadString(payload.brand);
  const existing = await store.findNeuroPromptSet(projectId, NEURO_CHECK_LIMITS.adHocSetName);

  let set = existing;
  if (set === null) {
    const domain = payloadString(payload.domain) ?? (await store.getProjectDomain(projectId));
    if (domain === null) {
      throw new JobError(
        "validation",
        "neuro_check: у проекта нет домена — не с чем сравнивать упоминания",
      );
    }
    const id = await store.createNeuroPromptSet({
      projectId,
      name: NEURO_CHECK_LIMITS.adHocSetName,
      brand: brand ?? domain,
      domain,
      competitors: payloadStringList(payload.competitors),
      region: payloadString(payload.region),
      language: payloadString(payload.language) ?? "ru",
    });
    set = await store.getNeuroPromptSet(id);
    if (set === null) {
      throw new JobError("unknown", "neuro_check: не удалось создать набор промптов");
    }
  }

  const inputPrompts = payloadPrompts(payload.prompts);
  if (inputPrompts.length > 0) {
    await store.upsertNeuroPrompts(
      set.id,
      inputPrompts.map((text, index) => ({ text, priority: index })),
    );
  }
  const prompts = await store.listNeuroPrompts(set.id, NEURO_CHECK_LIMITS.maxSetPrompts);
  return { set, prompts, brandFromDomain: brand === null && set.brand === set.domain };
}

interface EngineRunInput {
  engine: NeuroEngine;
  prompts: readonly NeuroPromptRow[];
  set: NeuroPromptSetRow;
  region: string | null;
  language: string;
  sessionId: string;
  profilePath: string;
  transport: NeuroTransport;
  evidence: NeuroEvidenceSink;
  sleep: (ms: number) => Promise<void>;
  pacingMinMs: number;
  pacingMaxMs: number;
  timeoutMs: number;
  signal: AbortSignal;
  now: () => Date;
}

interface EngineRunResult {
  rows: SpotCheckRow[];
  entries: NeuroCheckEntry[];
  records: AiCheckRecord[];
  okCount: number;
  failures: number;
}

async function runEngine(input: EngineRunInput): Promise<EngineRunResult> {
  const rows: SpotCheckRow[] = [];
  const entries: NeuroCheckEntry[] = [];
  const records: AiCheckRecord[] = [];
  let pacingMs = input.pacingMinMs;
  let okCount = 0;
  let failures = 0;

  for (let index = 0; index < input.prompts.length; index += 1) {
    if (input.signal.aborted) throw aborted();
    const prompt = input.prompts[index];
    if (prompt === undefined) continue;

    if (index > 0) {
      await input.sleep(pacingMs);
      if (input.signal.aborted) throw aborted();
    }

    const asked = await input.transport.ask({
      engine: input.engine,
      prompt: prompt.text,
      region: input.region,
      language: input.language,
      profilePath: input.profilePath,
      timeoutMs: input.timeoutMs,
    });

    if (!asked.ok) {
      failures += 1;
      pacingMs = Math.min(input.pacingMaxMs, Math.max(input.pacingMinMs, pacingMs * 2));
      const row: SpotCheckRow = {
        engine: input.engine,
        status: asked.status,
        brandMentioned: false,
        siteCited: false,
        siteSourcePosition: null,
      };
      rows.push(row);
      entries.push({
        engine: input.engine,
        prompt: prompt.text,
        status: asked.status,
        reason: asked.reason,
        brandMentions: 0,
        competitorMentions: {},
        sources: 0,
        siteCited: false,
        siteSourcePosition: null,
        fanoutQueries: [],
        answerRef: null,
        screenshotRef: null,
      });
      records.push({
        promptId: prompt.id,
        engine: input.engine,
        region: input.region,
        checkedAt: input.now(),
        answerRef: null,
        screenshotRef: null,
        answerText: null,
        sources: [],
        brandMentions: { count: 0, positions: [] },
        competitorMentions: {},
        fanoutQueries: [],
        siteCited: false,
        siteSourcePosition: null,
        citationQuality: "unknown",
        status: asked.status,
        sessionId: input.sessionId,
      });
      continue;
    }

    const parsed = parseNeuroAnswer(input.engine, asked.snapshot, {
      brand: input.set.brand,
      domain: input.set.domain,
      competitors: input.set.competitors,
      promptText: prompt.text,
    });

    let refs: NeuroEvidenceRefs = { answerRef: null, screenshotRef: null };
    if (parsed.snapshot !== null) {
      refs = await input.evidence.record(parsed.snapshot, prompt.text);
    }

    const status = parsed.status;
    if (status === "ok") {
      okCount += 1;
      pacingMs = input.pacingMinMs;
    } else {
      failures += 1;
      pacingMs = Math.min(input.pacingMaxMs, Math.max(input.pacingMinMs, pacingMs * 2));
    }

    const competitorCounts: Record<string, number> = {};
    for (const [name, mention] of Object.entries(parsed.mentions.competitors)) {
      competitorCounts[name] = mention.count;
    }

    rows.push({
      engine: input.engine,
      status,
      brandMentioned: parsed.mentions.brand.count > 0,
      siteCited: parsed.siteCited,
      siteSourcePosition: parsed.siteSourcePosition,
    });
    entries.push({
      engine: input.engine,
      prompt: prompt.text,
      status,
      reason: parsed.reason,
      brandMentions: parsed.mentions.brand.count,
      competitorMentions: competitorCounts,
      sources: parsed.sources.length,
      siteCited: parsed.siteCited,
      siteSourcePosition: parsed.siteSourcePosition,
      fanoutQueries: parsed.fanoutQueries,
      answerRef: refs.answerRef,
      screenshotRef: refs.screenshotRef,
    });
    records.push({
      promptId: prompt.id,
      engine: input.engine,
      region: input.region,
      checkedAt: input.now(),
      answerRef: refs.answerRef,
      screenshotRef: refs.screenshotRef,
      answerText: parsed.answerText,
      sources: toAiSources(parsed.sources),
      brandMentions: {
        count: parsed.mentions.brand.count,
        positions: parsed.mentions.brand.positions,
      },
      competitorMentions: parsed.mentions.competitors as unknown as Record<string, unknown>,
      fanoutQueries: parsed.fanoutQueries,
      siteCited: parsed.siteCited,
      siteSourcePosition: parsed.siteSourcePosition,
      citationQuality: heuristicCitationQuality({
        siteDomain: input.set.domain,
        sources: parsed.sources,
        answerText: parsed.answerText,
      }),
      status,
      sessionId: input.sessionId,
    });
  }

  return { rows, entries, records, okCount, failures };
}

export function createNeuroCheckHandler(
  store: DomainStore,
  options: NeuroHandlerOptions = {},
): JobHandler {
  return {
    id: "neuro_check",
    kinds: ["neuro_check"],

    async handle(ctx: JobContext): Promise<HandlerResult> {
      if (ctx.job.lane !== "browser") {
        throw new JobError(
          "engine_unavailable",
          "neuro_check: живые сессии доступны только в browser-lane (§28.28)",
        );
      }

      const payload = ctx.job.payload;
      const projectId = payloadString(payload.projectId);
      if (projectId === null) {
        throw new JobError("validation", "neuro_check: нужен payload.projectId");
      }
      const engines = payloadEngines(payload);
      if (engines.length === 0) {
        throw new JobError("validation", "neuro_check: нужен хотя бы один движок");
      }

      const promptSet = await resolvePromptSet(store, payload, projectId);
      if (promptSet.prompts.length === 0) {
        throw new JobError("validation", "neuro_check: нет промптов для проверки");
      }

      const now = options.now ?? (() => new Date());
      const sleep = options.sleep ?? defaultSleep;
      const pacingMinMs = options.pacingMinMs ?? NEURO_CHECK_LIMITS.pacingMinMs;
      const pacingMaxMs = options.pacingMaxMs ?? NEURO_CHECK_LIMITS.pacingMaxMs;
      const timeoutMs = options.timeoutMs ?? NEURO_CHECK_LIMITS.timeoutMs;
      const maxPrompts = options.maxPromptsPerEngine ?? NEURO_CHECK_LIMITS.maxPromptsPerEngine;

      const transport = options.transport ?? createPlaywrightTransport();
      const evidence =
        options.evidence ??
        createNeuroEvidenceSinkFromDir({
          evidenceDir: options.evidenceDir ?? ctx.env.EVIDENCE_DIR,
          recorder: store,
          now,
        });

      const prompts = promptSet.prompts.slice(0, maxPrompts);
      const region = payloadString(payload.region) ?? promptSet.set.region;
      const language = payloadString(payload.language) ?? promptSet.set.language;

      const sessions: NeuroSessionReport[] = [];
      const missingSessions: NeuroEngine[] = [];
      const notes: string[] = [];
      const rows: SpotCheckRow[] = [];
      const entries: NeuroCheckEntry[] = [];
      const records: AiCheckRecord[] = [];
      let okCount = 0;
      let failures = 0;

      for (const engine of engines) {
        if (ctx.signal.aborted) throw aborted();

        // Патч v3.8.1 §4: drifted-парсер не проверяем — пауза до обновления
        // селекторов, чтобы не засорять ai_checks некорректными ответами.
        const health = await store.getNeuroEngineHealth(engine);
        if (health?.status === "drifted" || health?.status === "paused") {
          notes.push(
            `${engine}: парсер ${health.status} (canary) — проверки на паузе, требуется обновление селекторов`,
          );
          missingSessions.push(engine);
          continue;
        }

        const resolved = await store.findNeuroSession(projectId, engine);
        if ("missing" in resolved) {
          missingSessions.push(engine);
          continue;
        }

        // §13.2: статус сессии известен при постановке. expired/login_required и
        // captcha — честный отказ этой unit-джобы, а не попытка «на авось».
        // Другие движки идут отдельными unit-джобами и не страдают.
        if (resolved.session.status === "captcha") {
          throw new JobError(
            "captcha_timeout",
            `neuro_check: сессия ${engine} помечена как captcha — нужен ручной вход`,
          );
        }
        if (
          resolved.session.status === "expired" ||
          resolved.session.status === "login_required"
        ) {
          throw new JobError(
            "session_login_required",
            `neuro_check: сессия ${engine} в статусе ${resolved.session.status} — требуется повторный вход`,
          );
        }

        const enqueuedSessionId = payloadString(payload.sessionId);
        if (enqueuedSessionId !== null && enqueuedSessionId !== resolved.session.id) {
          notes.push(
            `сессия ${engine} переразрешена: ${resolved.session.id} вместо ${enqueuedSessionId} (сессии менялись после постановки)`,
          );
        }

        sessions.push({
          engine,
          sessionId: resolved.session.id,
          scope: resolved.scope,
          status: resolved.session.status,
        });

        const run = await runEngine({
          engine,
          prompts,
          set: promptSet.set,
          region,
          language,
          sessionId: resolved.session.id,
          profilePath: resolved.session.profilePath,
          transport,
          evidence,
          sleep,
          pacingMinMs,
          pacingMaxMs,
          timeoutMs,
          signal: ctx.signal,
          now,
        });
        rows.push(...run.rows);
        entries.push(...run.entries);
        records.push(...run.records);
        okCount += run.okCount;
        failures += run.failures;
      }

      if (sessions.length === 0) {
        throw new JobError(
          "session_missing",
          `neuro_check: нет нейро-сессий ни для одного движка (${engines.join(", ")}). Создайте сессию в Admin UI`,
        );
      }

      await store.saveAiChecks(records);

      const summary = summarizeSpot(rows);
      const checkedAt = now().toISOString();

      if (missingSessions.length > 0) {
        notes.push(
          `нет сессии: ${missingSessions.join(", ")} — эти движки не проверялись (§13.2)`,
        );
      }
      const expired = sessions.filter((session) => session.status !== "active");
      if (expired.length > 0) {
        notes.push(
          `сессия не active: ${expired
            .map((session) => `${session.engine}=${session.status}`)
            .join(", ")} — результат может быть логин-стеной`,
        );
      }
      if (promptSet.brandFromDomain) {
        notes.push(
          `бренд не задан — упоминания считаются по домену ${promptSet.set.domain}`,
        );
      }
      if (promptSet.set.competitors.length === 0) {
        notes.push("конкуренты не заданы — сравнение долей не считалось");
      }
      if (promptSet.prompts.length > prompts.length) {
        notes.push(
          `промптов в наборе ${promptSet.prompts.length}, проверено ${prompts.length} — лимит §13.4`,
        );
      }
      notes.push(
        "результат зависит от сессии и региона: между разными сессиями сравнивать нельзя (§13.7)",
      );

      const report: NeuroCheckReport = {
        checkedAt,
        projectId,
        setId: promptSet.set.id,
        setName: promptSet.set.name,
        brand: promptSet.set.brand,
        domain: promptSet.set.domain,
        region,
        language,
        engines,
        prompts: prompts.length,
        entries,
        summary,
        sessions,
        missingSessions,
        notes,
        limits: {
          maxPromptsPerEngine: maxPrompts,
          pacingMinMs,
          pacingMaxMs,
          timeoutMs,
        },
      };

      await store.updateRunManifest(ctx.job.runId, { neuroCheck: report });

      ctx.log.info("neuro_check finished", {
        projectId,
        engines: engines.length,
        prompts: prompts.length,
        checked: rows.length,
        ok: okCount,
        failures,
        missing: missingSessions.length,
        mentionRate: summary.mentionRate,
        citationRate: summary.citationRate,
      });

      const total = rows.length;
      return { completeness: total === 0 ? 0 : Math.round((okCount / total) * 10_000) / 10_000 };
    },
  };
}
