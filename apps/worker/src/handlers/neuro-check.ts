import { z } from "zod";
import {
  NEURO_LIMITS,
  NEURO_PROFILES,
  citationQualityFromLlmScore,
  heuristicCitationQuality,
  isSentiment,
  isUsablePrompt,
  normalizeSentimentAspects,
  type SentimentAssessment,
  parseNeuroAnswer,
  summarizeSpot,
  repeatsNeeded,
  type NeuroCheckStatus,
  type NeuroEngine,
  type NeuroTransport,
  type SpotCheckRow,
  type SpotSummary,
} from "@seo/neuro";
import type { AiCheckRecord, AiCheckSource, NeuroPromptRow, NeuroPromptSetRow } from "@seo/db";
import type { LlmProvider } from "@seo/llm";
import { JobError, type Env } from "@seo/shared";
import { neuroTransportFromEnv } from "../browser/neuro-transport";
import {
  createNeuroEvidenceSinkFromDir,
  type NeuroEvidenceRefs,
  type NeuroEvidenceSink,
} from "../evidence/neuro";
import type { DomainStore } from "./store";
import type { HandlerResult, JobContext, JobHandler, ModelResolver } from "./types";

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
  /** Патч v3.8.1 §2: квота LLM-оценок качества цитирования на run. */
  citationLlmQuota: 20,
  /**
   * Серия повторов промпта (docs/specs/neuro-visibility-stats.md): ответ
   * движка случаен, видимость — доля попаданий на серии + интервал Уилсона.
   * 25 повторов дают ошибку ±20 п.п. при 95%; больше за один run не гоняем —
   * серии накапливаются через neuro_monitoring.
   */
  maxRepeatsPerRun: 25,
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
  /**
   * Патч v3.8.1 §2: LLM-уровень качества цитирования (по квоте).
   * Если задан и эвристика не сработала (`passing_mention`/`unknown`),
   * фрагмент ответа уходит в LLM с промптом 1..4.
   */
  citationLlm?: CitationQualityLlm;
  /** Квота LLM-вызовов качества цитирования на один run (по умолчанию 20). */
  citationLlmQuota?: number;
  /**
   * Патч v3.8.1 §2: LLM-провайдер окружения для оценки качества цитирования
   * (прод-адаптер строится через createCitationQualityLlm). Тесты
   * подсовывают готовый citationLlm вместо этого.
   */
  citationProviderFactory?: (env: Env) => LlmProvider;
  /** §9.3: выбор модели для задачи citation_quality из политики workspace. */
  resolveModel?: ModelResolver;
}

/** Порт LLM для оценки качества цитирования (патч v3.8.1 §2). */
export interface CitationQualityLlm {
  assess(input: { answerText: string; url: string }): Promise<CitationAssessment | null>;
}

/** Результат LLM-оценки: качество цитирования + тональность бренда (neuro-sentiment). */
export interface CitationAssessment {
  score: 1 | 2 | 3 | 4;
  sentiment: SentimentAssessment | null;
}

const CITATION_SENTIMENTS = ["positive", "negative", "neutral", "mixed"] as const;

const citationQualitySchema = z.object({
  score: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
  // neuro-sentiment: тональность упоминаний бренда; null — бренд не упомянут.
  sentiment: z.enum(CITATION_SENTIMENTS).nullable().optional(),
  sentiment_score: z.number().min(-1).max(1).nullable().optional(),
  aspects: z.record(z.string(), z.unknown()).nullable().optional(),
});

/**
 * Патч v3.8.1 §2: прод-адаптер LLM-уровня качества цитирования. Ошибка LLM
 * (недоступен, исчерпан бюджет, невалидный JSON) не роняет run (§9.6) —
 * score возвращает null и остаётся эвристическая оценка.
 */
export function createCitationQualityLlm(
  provider: LlmProvider,
  runId: string,
  resolveModel?: ModelResolver,
): CitationQualityLlm {
  return {
    async assess({ answerText, url }) {
      const model = resolveModel ? await resolveModel("citation_quality", runId) : null;
      if (resolveModel && model === null) return null;
      try {
        const result = await provider.completeStructured<z.infer<typeof citationQualitySchema>>({
          taskKind: "citation_quality",
          schemaName: "citation_quality",
          schema: citationQualitySchema,
          messages: [
            {
              role: "system",
              content:
                "Ты оцениваешь, как ИИ-поиск цитирует сайт. Шкала: 1 — сайт является основным источником ответа; " +
                "2 — сайт указан в списке источников среди других; 3 — сайт упомянут в тексте вскользь, без ссылки; " +
                "4 — упоминание негативное или сайт ошибочно связывают с темой. " +
                "Дополнительно оцени тональность, с которой ответ говорит ИМЕННО о бренде/сайте (не о теме вопроса). " +
                "Если бренд в ответе не упоминается — sentiment=null и sentiment_score=null. " +
                "aspects — объект только по обсуждаемым аспектам с ключами price|quality|support|features|reputation, " +
                "каждый элемент {\"sentiment\": \"positive|negative|neutral|mixed\", \"note\": \"краткая цитата/пояснение\"}. " +
                "Ответь строго JSON: {\"score\": 1|2|3|4, \"sentiment\": \"positive|negative|neutral|mixed\"|null, " +
                "\"sentiment_score\": -1..1|null, \"aspects\": {...}|null}.",
            },
            {
              role: "user",
              content:
                `Сайт: ${url}\n\nФрагмент ответа ИИ-поиска:\n${answerText.slice(0, 4000)}`,
            },
          ],
          ...(model !== null ? { options: { model } } : {}),
        });
        const value = result.value;
        const sentiment: SentimentAssessment | null =
          isSentiment(value.sentiment) && typeof value.sentiment_score === "number"
            ? {
                sentiment: value.sentiment,
                score: Math.max(-1, Math.min(1, value.sentiment_score)),
                aspects: normalizeSentimentAspects(value.aspects),
              }
            : null;
        return { score: value.score, sentiment };
      } catch {
        return null;
      }
    },
  };
}

export interface NeuroCheckEntry {
  engine: NeuroEngine;
  prompt: string;
  /** Номер повтора промпта в серии (1-based). */
  repeat: number;
  status: NeuroCheckStatus;
  reason: string | null;
  brandMentions: number;
  competitorMentions: Record<string, number>;
  sources: number;
  siteCited: boolean;
  siteSourcePosition: number | null;
  /** Патч v3.8.1 §2: качество цитирования (эвристика + LLM-уровень). */
  citationQuality: string;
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
  /** Сколько раз каждый промпт задавался движку (серия повторов). */
  repeats: number;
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
    /** Патч v3.8.1 §2: квота LLM-оценок качества цитирования. */
    citationLlmQuota: number;
    maxRepeatsPerRun: number;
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

/** Серия повторов: не число/мусор → 1, >max → clamp (docs/specs/neuro-visibility-stats.md). */
function payloadRepeats(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 1;
  return Math.min(
    NEURO_CHECK_LIMITS.maxRepeatsPerRun,
    Math.max(1, Math.floor(value)),
  );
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
  /** Для трассировки ai_checks → запуск. */
  runId: string;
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
  /** Серия повторов промпта (1 = разовая проверка). */
  repeats: number;
  /** Патч v3.8.1 §2: LLM-уровень качества цитирования + общий счётчик квоты. */
  citationLlm?: CitationQualityLlm;
  citationLlmBudget?: { calls: number; applied: number; skipped: number; quota: number };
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
  const citationLlm = input.citationLlm;
  const budget = input.citationLlmBudget;

  // Серия повторов: каждый промпт задаётся `repeats` раз, каждая попытка —
  // отдельная проверка. Порядок — промпт-мажорный (все повторы промпта подряд).
  const attempts = input.prompts.flatMap((prompt) =>
    Array.from({ length: input.repeats }, (_, index) => ({
      prompt,
      repeat: index + 1,
    })),
  );

  let attempt = 0;
  for (const { prompt, repeat } of attempts) {
    if (input.signal.aborted) throw aborted();

    // Пейсинг — между ЛЮБЫМИ попытками (и между промптами, и между
    // повторами): серия не должна превращаться в burst на движок.
    if (attempt > 0) {
      await input.sleep(pacingMs);
      if (input.signal.aborted) throw aborted();
    }
    attempt += 1;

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
        repeat,
        status: asked.status,
        reason: asked.reason,
        brandMentions: 0,
        competitorMentions: {},
        sources: 0,
        siteCited: false,
        siteSourcePosition: null,
        citationQuality: "unknown",
        fanoutQueries: [],
        answerRef: null,
        screenshotRef: null,
      });
      records.push({
        promptId: prompt.id,
        engine: input.engine,
        region: input.region,
        runId: input.runId,
        repeat,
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

    // Патч v3.8.1 §2: эвристика бесплатно; если не определила — LLM-уровень
    // по квоте. LLM недоступен/квота исчерпана → остаётся эвристика.
    let citationQuality = heuristicCitationQuality({
      siteDomain: input.set.domain,
      sources: parsed.sources,
      answerText: parsed.answerText,
    });
    // neuro-sentiment: тональность бренда из того же LLM-вызова; null —
    // LLM не вызывался, бренд не упомянут или ответ невалиден.
    let sentimentResult: SentimentAssessment | null = null;
    if (
      citationLlm !== undefined &&
      budget !== undefined &&
      status === "ok" &&
      (citationQuality === "passing_mention" || citationQuality === "unknown") &&
      parsed.answerText !== null
    ) {
      if (budget.calls >= budget.quota) {
        // Квота исчерпана — честно считаем, сколько осталось на эвристике.
        budget.skipped += 1;
      } else {
        budget.calls += 1;
        const firstOurs = parsed.sources.find(
          (source) => source.domain === input.set.domain || source.url.includes(input.set.domain),
        );
        const assessment = await citationLlm.assess({
          answerText: parsed.answerText,
          url: firstOurs?.url ?? `https://${input.set.domain}/`,
        });
        if (assessment !== null) {
          citationQuality = citationQualityFromLlmScore(assessment.score);
          sentimentResult = assessment.sentiment;
          budget.applied += 1;
        }
      }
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
      repeat,
      status,
      reason: parsed.reason,
      brandMentions: parsed.mentions.brand.count,
      competitorMentions: competitorCounts,
      sources: parsed.sources.length,
      siteCited: parsed.siteCited,
      siteSourcePosition: parsed.siteSourcePosition,
      citationQuality,
      fanoutQueries: parsed.fanoutQueries,
      answerRef: refs.answerRef,
      screenshotRef: refs.screenshotRef,
    });
    records.push({
      promptId: prompt.id,
      engine: input.engine,
      region: input.region,
      runId: input.runId,
      repeat,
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
      citationQuality,
      // neuro-sentiment: тональность только если бренд реально упомянут —
      // не выдумываем оценку чужого текста (спека: sentiment = null).
      sentiment:
        parsed.mentions.brand.count > 0 ? (sentimentResult?.sentiment ?? null) : null,
      sentimentScore:
        parsed.mentions.brand.count > 0 ? (sentimentResult?.score ?? null) : null,
      sentimentAspects:
        parsed.mentions.brand.count > 0 ? (sentimentResult?.aspects ?? {}) : {},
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
      const repeats = payloadRepeats(payload.repeats);

      const transport = options.transport ?? neuroTransportFromEnv(ctx.env).transport;
      const evidence =
        options.evidence ??
        createNeuroEvidenceSinkFromDir({
          evidenceDir: options.evidenceDir ?? ctx.env.EVIDENCE_DIR,
          recorder: store,
          now,
        });

      // Пауза промпта исключает его из проверок; срез offset/limit позволяет
      // разбивать набор на несколько unit-джоб без потери промптов.
      const activePrompts = promptSet.prompts.filter((prompt) => prompt.status !== "paused");
      const rawOffset = payload.promptOffset;
      const promptOffset =
        typeof rawOffset === "number" && Number.isFinite(rawOffset)
          ? Math.max(0, Math.trunc(rawOffset))
          : 0;
      const rawLimit = payload.promptLimit;
      const promptLimit =
        typeof rawLimit === "number" && Number.isFinite(rawLimit)
          ? Math.min(500, Math.max(1, Math.trunc(rawLimit)))
          : maxPrompts;
      const prompts = activePrompts.slice(promptOffset, promptOffset + promptLimit);
      if (prompts.length === 0) {
        ctx.log.info("neuro_check: пустой срез промптов — проверять нечего", {
          promptOffset,
          promptLimit,
          active: activePrompts.length,
        });
        return { completeness: 1 };
      }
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

      // Патч v3.8.1 §2: LLM-уровень качества цитирования. Порт может быть
      // подсунут тестами; в проде строится от LLM-провайдера env (§9.3,
      // модель — из политики workspace). Квота — на весь run (default 20).
      const citationProvider = options.citationProviderFactory?.(ctx.env) ?? null;
      const citationLlmPort =
        options.citationLlm ??
        (citationProvider
          ? createCitationQualityLlm(citationProvider, ctx.job.runId, options.resolveModel)
          : undefined);
      const citationLlmBudget = {
        calls: 0,
        applied: 0,
        skipped: 0,
        quota: options.citationLlmQuota ?? NEURO_CHECK_LIMITS.citationLlmQuota,
      };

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
          runId: ctx.job.runId,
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
          repeats,
          ...(citationLlmPort !== undefined ? { citationLlm: citationLlmPort } : {}),
          citationLlmBudget,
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
      const pausedCount = promptSet.prompts.length - activePrompts.length;
      if (pausedCount > 0) notes.push(`промптов на паузе: ${pausedCount} — не проверяются`);
      if (activePrompts.length > prompts.length) {
        notes.push(
          `активных промптов ${activePrompts.length}, проверено ${prompts.length} (срез ${promptOffset}..${promptOffset + prompts.length}) — остальное проверяют следующие unit-джобы`,
        );
      }
      notes.push(
        "результат зависит от сессии и региона: между разными сессиями сравнивать нельзя (§13.7)",
      );
      if (repeats > 1) {
        notes.push(
          `каждый промпт задан ${repeats} раз(а) подряд — видимость считается как доля попаданий на серии с интервалом Уилсона`,
        );
      }
      const repeatsFor20 = repeatsNeeded(0.2);
      const repeatsFor10 = repeatsNeeded(0.1);
      if (repeats < repeatsFor20) {
        notes.push(
          `повторов на промпт ${repeats} < ${repeatsFor20}: погрешность доли шире ±20 п.п.; для ±10 п.п. нужно ≥${repeatsFor10} — добирайте сериями через neuro_monitoring`,
        );
      }
      if (citationLlmPort !== undefined && citationLlmBudget.applied > 0) {
        notes.push(
          `качество цитирования уточнено LLM в ${citationLlmBudget.applied} проверке(ах) (квота ${citationLlmBudget.quota})`,
        );
      }
      if (citationLlmBudget.skipped > 0) {
        notes.push(
          `квота LLM-оценок качества цитирования исчерпана: ${citationLlmBudget.skipped} проверке(й) осталась эвристическая оценка`,
        );
      }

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
        repeats,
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
          citationLlmQuota: citationLlmBudget.quota,
          maxRepeatsPerRun: NEURO_CHECK_LIMITS.maxRepeatsPerRun,
        },
      };

      // Один run = несколько unit-джоб (по одной на движок): `updateRunManifest`
      // заменил бы ключ целиком, и параллельные юниты теряли бы отчёты друг
      // друга. Атомарный append — как у SERP (`manifest.serp`).
      await store.appendRunManifestItem(ctx.job.runId, "neuroChecks", report);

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
