import {
  CHAT_LIMITS,
  CHAT_PROMPT_VERSION,
  buildChatPrompt,
  buildProjectDocs,
  chatAnswerSchema,
  chatPayloadSchema,
  countByKind,
  retrieve,
  type ChatAnswer,
  type ChatCitationResolved,
  type ChatReport,
  type DigestFinding,
  type ProjectDigest,
} from "@seo/retrieval";
import { LlmError, createEmbeddingProvider, selectEvidence, type EmbeddingProvider, type LlmProvider } from "@seo/llm";
import { RULES_BY_ID } from "@seo/core";
import { JobError, type Env } from "@seo/shared";
import type { DomainStore } from "./store";
import type { HandlerResult, JobContext, JobHandler, ModelResolver } from "./types";

/**
 * F-T3-04: agent-чат по данным проекта.
 *
 * Чат read-only: обработчик только читает БД и отдаёт ответ модели. Retrieval
 * лексический (`packages/retrieval`), эмбеддингов нет — провайдер не выбран
 * (F-T3-02), а «похожесть по смыслу» без них не изображается.
 *
 * Модель видит только фрагменты, собранные из реальных строк. Цитаты сверяются
 * с выдачей: `ref`, которого там нет, отбрасывается и считается в
 * `droppedCitations`, а не попадает в ответ как источник. Пустая выдача — это
 * честное `insufficientData`, а не «всё хорошо» (§28.8).
 */

export interface ChatHandlerOptions {
  /** Фабрика провайдера из env; отсутствует — шаг честно недоступен. */
  providerFactory?: (env: Env) => LlmProvider;
  /** §9.3: модель для задачи из каталога и политики. */
  resolveModel?: ModelResolver;
  now?: () => Date;
  /** F-T3-02: гибридный retrieval; без векторов — честный BM25. */
  embeddingProviderFactory?: (env: Env) => EmbeddingProvider;
}

const POSITION_WINDOW_DAYS = 30;
const MAX_POSITIONS = 200;
const MAX_FINDINGS = 50;
const MAX_FILTERS = 20;
const MAX_NEURO = 30;
const MAX_TODOS = 50;

/** Дедуп находок: снапшот аудита и findings рана описывают одни и те же страницы. */
function findingKey(finding: {
  ruleId: string;
  url: string | null;
  data?: Record<string, unknown>;
}): string {
  const message = typeof finding.data?.message === "string" ? finding.data.message : "";
  return `${finding.ruleId}|${finding.url ?? ""}|${message}`;
}

interface SnapshotFindingLike {
  ruleId: string;
  severity: string;
  url: string | null;
  message?: string;
}

/** Находки из последнего audit-снапшота проекта (мониторинг), если он есть. */
function snapshotFindings(data: Record<string, unknown>): SnapshotFindingLike[] {
  const findings = data.findings;
  if (!Array.isArray(findings)) return [];
  const out: SnapshotFindingLike[] = [];
  for (const entry of findings) {
    if (typeof entry !== "object" || entry === null) continue;
    const row = entry as Record<string, unknown>;
    if (typeof row.ruleId !== "string") continue;
    const severity = row.severity === "critical" || row.severity === "warning" ? row.severity : "info";
    out.push({
      ruleId: row.ruleId,
      severity,
      url: typeof row.url === "string" ? row.url : null,
      ...(typeof row.message === "string" ? { message: row.message } : {}),
    });
  }
  return out;
}

function reasonOf(error: unknown): string {
  if (error instanceof LlmError) return `${error.code}: ${error.message}`;
  return error instanceof Error ? error.message : String(error);
}

function aggregateFindings(
  findings: readonly {
    ruleId: string;
    severity: string;
    url: string | null;
    data?: Record<string, unknown>;
  }[],
): DigestFinding[] {
  const byRule = new Map<
    string,
    { severity: string; count: number; urls: string[]; messages: string[] }
  >();
  for (const finding of findings) {
    const entry = byRule.get(finding.ruleId);
    const message =
      typeof finding.data?.message === "string" && finding.data.message !== ""
        ? finding.data.message
        : null;
    if (entry === undefined) {
      byRule.set(finding.ruleId, {
        severity: finding.severity,
        count: 1,
        urls: finding.url ? [finding.url] : [],
        messages: message ? [message] : [],
      });
      continue;
    }
    entry.count += 1;
    if (finding.url && entry.urls.length < 3 && !entry.urls.includes(finding.url)) {
      entry.urls.push(finding.url);
    }
    // Лексический retrieval ищет по тексту: русские message из data.message —
    // единственный человекочитаемый слой находки (ruleId — английский id).
    if (message && entry.messages.length < 3 && !entry.messages.includes(message)) {
      entry.messages.push(message);
    }
  }
  const candidates = [...byRule.entries()].map(([ruleId, entry]) => ({
    ruleId,
    severity: entry.severity,
    // impact берём из манифеста правил: «важность» правила — не то же самое,
    // что количество найденных страниц.
    impact: RULES_BY_ID.get(ruleId)?.impact,
    affected: entry.count,
    examples: entry.urls,
  }));

  // §9.8: ранг — severity × impact, а не «сколько нашлось»; не больше
  // MAX_FINDINGS правил и 3 примеров на правило. selectEvidence возвращает
  // только EvidenceItem — messages привязываем обратно по ruleId.
  const messagesByRule = new Map(
    [...byRule.entries()].map(([ruleId, entry]) => [ruleId, entry.messages]),
  );
  return selectEvidence(candidates, { maxFindings: MAX_FINDINGS }).items.map((item) => ({
    ruleId: item.ruleId,
    severity: item.severity,
    count: item.affected,
    sampleUrls: item.examples,
    sampleMessages: messagesByRule.get(item.ruleId) ?? [],
  }));
}

export async function loadDigest(store: DomainStore, projectId: string): Promise<ProjectDigest> {
  const [domain, crawlGraph, positions, filters, neuro, competitors, todos, auditSnapshots] =
    await Promise.all([
      store.getProjectDomain(projectId),
      store.getLatestCrawlGraph(projectId),
      store.listPositionSnapshots({ projectId, windowDays: POSITION_WINDOW_DAYS }),
      store.listFilterChecks(projectId),
      store.listNeuroMetricsDaily({ projectId, limit: MAX_NEURO }),
      store.listProjectCompetitors(projectId),
      store.listTodoTasks(projectId),
      store.listAuditSnapshots(projectId, 1),
    ]);

  // Находки живут в run-е краула, а не в проекте: берём последний краул.
  // Плюс находки последнего audit-снапшота — мониторинг пересчитывает их
  // по актуальному состоянию, и без них чат не видит «текущие» проблемы,
  // если свежего краула ещё не было.
  const findings = crawlGraph ? await store.listFindings(crawlGraph.runId) : [];
  const seen = new Set(findings.map(findingKey));
  const snapshotRows = (auditSnapshots[0]?.data ? snapshotFindings(auditSnapshots[0].data) : [])
    .filter((finding) => {
      const key = `${finding.ruleId}|${finding.url ?? ""}|${finding.message ?? ""}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map((finding) => ({
      ruleId: finding.ruleId,
      severity: finding.severity,
      url: finding.url,
      data: { message: finding.message ?? "" },
    }));
  const allFindings = [...findings, ...snapshotRows];

  return {
    domain,
    crawl: crawlGraph
      ? {
          runId: crawlGraph.runId,
          pages: crawlGraph.pages.length,
          links: crawlGraph.links.length,
        }
      : null,
    findings: aggregateFindings(allFindings),
    positions: positions.slice(0, MAX_POSITIONS).map((row) => ({
      phrase: row.phrase,
      engine: row.engine,
      region: row.region,
      date: row.date,
      position: row.organicPosition,
      url: row.rankingUrl,
      status: row.status,
    })),
    filters: filters.slice(0, MAX_FILTERS).map((row) => ({
      url: row.url,
      verdict: row.verdict,
      confidence: row.confidence,
      checkedAt: row.checkedAt.toISOString(),
    })),
    neuro: neuro.map((row) => ({
      engine: row.engine,
      date: row.date,
      promptsChecked: row.promptsChecked,
      mentionRate: row.mentionRate,
      citationRate: row.citationRate,
      sov: row.sov,
      geoRank: row.geoRank,
    })),
    competitors: competitors.map((row) => ({
      domain: row.domain,
      name: row.name,
      siteType: row.siteType,
    })),
    todos: todos.slice(0, MAX_TODOS).map((row) => ({
      taskKey: row.taskKey,
      titleRu: row.titleRu,
      priority: row.priority,
      status: row.status,
      scope: row.scope,
      affected: row.affected,
    })),
  };
}

function resolveCitations(
  answer: ChatAnswer,
  hits: readonly { ref: string; kind: ChatCitationResolved["kind"]; title: string }[],
): { citations: ChatCitationResolved[]; dropped: number } {
  const byRef = new Map(hits.map((hit) => [hit.ref, hit]));
  const citations: ChatCitationResolved[] = [];
  const seen = new Set<string>();
  let dropped = 0;
  for (const citation of answer.citations) {
    if (seen.has(citation.ref)) continue;
    const hit = byRef.get(citation.ref);
    if (hit === undefined) {
      // Ссылка, которой нет в выдаче: модель её выдумала — в ответ не пускаем.
      dropped += 1;
      continue;
    }
    seen.add(citation.ref);
    citations.push({ ref: hit.ref, kind: hit.kind, title: hit.title, note: citation.note });
  }
  return { citations, dropped };
}

function baseReport(input: {
  projectId: string;
  question: string;
  retrieval: ChatReport["retrieval"];
  generatedAt: string;
  injectionSignals?: string[];
}): ChatReport {
  return {
    status: "unavailable",
    projectId: input.projectId,
    question: input.question,
    model: null,
    promptVersion: CHAT_PROMPT_VERSION,
    retrieval: input.retrieval,
    answer: null,
    citations: [],
    droppedCitations: 0,
    insufficientData: false,
    followUps: [],
    injectionSignals: input.injectionSignals ?? [],
    usage: null,
    costUsd: null,
    reason: null,
    generatedAt: input.generatedAt,
  };
}

export function createChatHandler(
  store: DomainStore,
  options: ChatHandlerOptions = {},
): JobHandler {
  return {
    id: "project_chat",
    kinds: ["project_chat"],

    async handle(ctx: JobContext): Promise<HandlerResult> {
      const { job, log } = ctx;
      if (job.lane === "browser") {
        throw new JobError(
          "engine_unavailable",
          "project_chat: LLM не требует браузера — запустите в service-lane",
        );
      }

      const parsed = chatPayloadSchema.safeParse(job.payload);
      if (!parsed.success) {
        throw new JobError(
          "validation",
          `project_chat: ${parsed.error.issues
            .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
            .join("; ")}`,
        );
      }
      const payload = parsed.data;

      // Чат читает данные проекта из payload; run не должен смотреть на чужой
      // проект даже при ошибке постановки.
      const run = await ctx.queue.getRun(job.runId);
      if (run !== null && run.projectId !== null && run.projectId !== payload.projectId) {
        throw new JobError(
          "validation",
          "project_chat: projectId payload не совпадает с проектом запуска",
        );
      }

      const now = options.now ?? (() => new Date());
      const generatedAt = now().toISOString();

      const digest = await loadDigest(store, payload.projectId);
      const docs = buildProjectDocs(digest);
      const vectorScores = new Map<string, number>();
      if (docs.length > 0) {
        try {
          const embedder = options.embeddingProviderFactory
            ? options.embeddingProviderFactory(ctx.env)
            : createEmbeddingProvider(ctx.env);
          const [queryVector] = await embedder.embed([payload.question]);
          if (queryVector) {
            const found = await store.searchProjectEmbeddings({
              projectId: payload.projectId,
              model: embedder.model,
              embedding: queryVector,
              limit: Math.max(20, payload.topK),
            });
            for (const row of found) vectorScores.set(row.docRef, row.similarity);
          }
        } catch {
          // Векторов нет или провайдер недоступен — остаётся честный BM25.
        }
      }
      const hits = retrieve(docs, payload.question, {
        topK: payload.topK,
        vectorScores,
        vectorWeight: 0.25,
      });
      const prompt = buildChatPrompt(payload.question, hits);
      const retrieval = {
        docs: docs.length,
        hits: hits.length,
        topK: payload.topK,
        byKind: countByKind(docs),
      };
      const base = baseReport({
        projectId: payload.projectId,
        question: payload.question,
        retrieval,
        generatedAt,
        injectionSignals: prompt.untrusted.signals,
      });

      if (prompt.untrusted.signals.length > 0) {
        // Не блокируем ответ: инъекция в данных — это находка, а не повод
        // молчать. Фиксируем в отчёте и логе, чтобы её было видно в разборе.
        log.warn("prompt-injection signals in evidence", {
          signals: prompt.untrusted.signals,
        });
      }

      if (hits.length === 0) {
        // Нет фрагментов — не зовём модель: она бы начала додумывать. Отвечаем
        // детерминированно и честно помечаем, что данных нет.
        const report: ChatReport = {
          ...base,
          status: "done",
          answer:
            "По данным проекта не нашлось фрагментов, отвечающих на вопрос. " +
            "Уточните вопрос или сначала соберите данные (краул, позиции, нейро-проверки, TO DO).",
          insufficientData: true,
        };
        await store.updateRunManifest(job.runId, { chat: report });
        log.info("project chat answered without fragments", { projectId: payload.projectId });
        return { completeness: 1 };
      }

      const provider = options.providerFactory?.(ctx.env) ?? null;
      if (provider === null) {
        const report: ChatReport = {
          ...base,
          reason: "LLM-провайдер не настроен (нет LLM_API_KEY/LLM_BASE_URL)",
        };
        await store.updateRunManifest(job.runId, { chat: report });
        log.info("project chat skipped", { reason: report.reason });
        return { completeness: 0 };
      }

      try {
        // §9.3: модель задачи — из каталога и политики, а не из env напрямую.
        // `null` при настроенном резолвере означает «политика не пропускает
        // ни одну модель»: честно недоступно, а не вызов «на удачу».
        const taskModel = options.resolveModel
          ? await options.resolveModel("project_chat", job.runId)
          : null;
        if (options.resolveModel && taskModel === null) {
          const report: ChatReport = {
            ...base,
            reason: "нет доступной включённой модели LLM",
          };
          await store.updateRunManifest(job.runId, { chat: report });
          log.warn("project chat has no available llm model");
          return { completeness: 0 };
        }

        const result = await provider.completeStructured({
          taskKind: "project_chat",
          schemaName: "project_chat_answer",
          schema: chatAnswerSchema,
          messages: prompt.messages,
          // Reasoning-модель тратит часть лимита на рассуждение: держим запас,
          // иначе finish_reason=length и пустой content (§36).
          options: {
            temperature: 0.2,
            maxTokens: 8_000,
            timeoutMs: 180_000,
            ...(taskModel ? { model: taskModel } : {}),
          },
          maxRetries: 1,
        });

        const resolved = resolveCitations(result.value, hits);
        const report: ChatReport = {
          ...base,
          status: "done",
          model: result.completion.model,
          answer: result.value.answer,
          citations: resolved.citations,
          droppedCitations: resolved.dropped,
          insufficientData: result.value.insufficientData,
          followUps: result.value.followUps.slice(0, CHAT_LIMITS.maxFollowUps),
          usage: result.completion.usage,
          costUsd: result.completion.costUsd,
        };
        await store.updateRunManifest(job.runId, { chat: report });
        log.info("project chat finished", {
          model: report.model,
          hits: retrieval.hits,
          citations: report.citations.length,
          droppedCitations: report.droppedCitations,
          retries: result.retries,
        });
        return { completeness: 1 };
      } catch (error) {
        const report: ChatReport = { ...base, reason: reasonOf(error) };
        await store.updateRunManifest(job.runId, { chat: report });
        log.warn("project chat degraded to unavailable", { reason: report.reason });
        return { completeness: 0 };
      }
    },
  };
}
