import { z } from "zod";
import { LlmError, type LlmProvider } from "@seo/llm";
import { JobError, type Env } from "@seo/shared";
import type { DomainStore } from "./store";
import type { JobContext, JobHandler, HandlerResult, ModelResolver } from "./types";

/**
 * F-T2-14, шаг `llm`: краткий нарратив по фактам прогона.
 *
 * Модель не создаёт данные — она пересказывает то, что уже посчитано (скор,
 * находки, техпроверки, интеграции, TO DO). Поэтому в промпт уходят только
 * rule_id/severity/URL и агрегаты, без сырого текста страниц: prompt-injection
 * из контента сайта сюда не дотягивается.
 *
 * Любая ошибка LLM деградирует прогон до fact-only (§9.6): шаг не бросает
 * исключение, а пишет `status=unavailable` и причину. Отчёт остаётся полным.
 */

export const LLM_NARRATIVE_MAX_CHARS = 4_000;

export const narrativeSchema = z.object({
  summary: z.string().min(1).max(LLM_NARRATIVE_MAX_CHARS),
  priorities: z.array(z.string().min(1).max(500)).max(10),
  risks: z.array(z.string().min(1).max(500)).max(10),
});

export type DiagnosticsNarrative = z.infer<typeof narrativeSchema>;

export interface LlmInterpretOptions {
  /** Фабрика провайдера из env; отсутствует — шаг честно недоступен. */
  providerFactory?: (env: Env) => LlmProvider;
  /** §9.3: модель для задачи из каталога и политики. */
  resolveModel?: ModelResolver;
}

export interface LlmInterpretReport {
  status: "done" | "unavailable";
  model: string | null;
  narrative: DiagnosticsNarrative | null;
  usage: { promptTokens: number; completionTokens: number; totalTokens: number } | null;
  costUsd: number | null;
  reason: string | null;
  generatedAt: string;
}

function hostOf(url: string | null): string {
  if (url === null) return "unknown";
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function severityCounts(findings: readonly { severity: string }[]): Record<string, number> {
  const counts: Record<string, number> = { critical: 0, warning: 0, info: 0 };
  for (const finding of findings) {
    counts[finding.severity] = (counts[finding.severity] ?? 0) + 1;
  }
  return counts;
}

function ruleCounts(findings: readonly { ruleId: string }[]): Array<{ ruleId: string; count: number }> {
  const counts = new Map<string, number>();
  for (const finding of findings) {
    counts.set(finding.ruleId, (counts.get(finding.ruleId) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([ruleId, count]) => ({ ruleId, count }))
    .sort((left, right) => right.count - left.count || left.ruleId.localeCompare(right.ruleId));
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * Техпроверки в промпт идут сводкой, а не постранично: 500 строк отчёта — это
 * ~200k токенов при нулевой пользе для нарратива. Модель получает агрегаты,
 * а детали остаются в `manifest.techChecks`.
 */
function techDigest(tech: unknown): Record<string, unknown> | null {
  const record = asRecord(tech);
  if (record === null) return null;
  const summary = asRecord(record.summary) ?? {};
  const headers = asRecord(summary.missingHeaders) ?? {};
  return {
    urlCount: num(record.urlCount),
    checked: num(record.checked),
    failed: num(record.failed),
    statusOk: num(summary.statusOk),
    statusError: num(summary.statusError),
    https: num(summary.https),
    slow: num(summary.slow),
    tlsIssues: num(summary.tlsIssues),
    redirectsTotal: num(summary.redirectsTotal),
    averageTtfbMs: num(summary.averageTtfbMs),
    maxTtfbMs: num(summary.maxTtfbMs),
    missingHeaders: Object.fromEntries(
      Object.entries(headers)
        .filter(([, value]) => typeof value === "number")
        .sort(([left], [right]) => left.localeCompare(right)),
    ),
  };
}

function integrationsDigest(integrations: unknown): Record<string, unknown> | null {
  const record = asRecord(integrations);
  if (record === null) return null;
  const one = (value: unknown): Record<string, unknown> | null => {
    const entry = asRecord(value);
    if (entry === null) return null;
    return {
      ok: entry.ok === true,
      summary: typeof entry.summary === "string" ? entry.summary : null,
      error: typeof entry.error === "string" ? entry.error : null,
    };
  };
  return {
    psi: one(record.psi),
    yandex: one(record.yandex),
    notes: Array.isArray(record.notes)
      ? record.notes.filter((note): note is string => typeof note === "string")
      : [],
  };
}

function todoDigest(todo: unknown): Record<string, unknown> | null {
  const record = asRecord(todo);
  if (record === null) return null;
  const tasks = Array.isArray(record.tasks) ? record.tasks : [];
  return {
    total: tasks.length,
    top: tasks.slice(0, 10).map((item) => {
      const task = asRecord(item);
      return {
        ruleId: task && typeof task.ruleId === "string" ? task.ruleId : null,
        severity: task && typeof task.severity === "string" ? task.severity : null,
        priority: task ? num(task.priority) : null,
        affected: task && Array.isArray(task.affected) ? task.affected.length : 0,
      };
    }),
  };
}

function buildPrompt(input: {
  host: string;
  score: number | null;
  findings: readonly { ruleId: string; severity: string; url: string | null }[];
  tech: unknown;
  integrations: unknown;
  todo: unknown;
}): string {
  const digest = {
    host: input.host,
    seoScore: input.score,
    findingsTotal: input.findings.length,
    severity: severityCounts(input.findings),
    byRule: ruleCounts(input.findings).slice(0, 20),
    techChecks: techDigest(input.tech),
    integrations: integrationsDigest(input.integrations),
    todo: todoDigest(input.todo),
  };
  return [
    "Сводка детерминированного аудита сайта. Опирайся только на эти факты.",
    "Не придумывай метрик, URL и причин, которых нет в JSON.",
    JSON.stringify(digest),
  ].join("\n\n");
}

function reasonOf(error: unknown): string {
  if (error instanceof LlmError) return `${error.code}: ${error.message}`;
  return error instanceof Error ? error.message : String(error);
}

export function createLlmInterpretHandler(
  store: DomainStore,
  options: LlmInterpretOptions = {},
): JobHandler {
  return {
    id: "llm_interpret",
    kinds: ["llm_interpret"],

    async handle(ctx: JobContext): Promise<HandlerResult> {
      const { job, log } = ctx;
      if (job.lane === "browser") {
        throw new JobError(
          "engine_unavailable",
          "llm_interpret: LLM не требует браузера — запустите в service-lane",
        );
      }

      const generatedAt = new Date().toISOString();
      const pages = await store.listCrawlPages(job.runId, 1);
      const host = hostOf(pages[0]?.url ?? null);
      const findings = await store.listFindings(job.runId);
      const score = await store.getScore(job.runId, "seo");
      const run = await ctx.queue.getRun(job.runId);
      const manifest = run?.manifest ?? {};

      const provider = options.providerFactory?.(ctx.env) ?? null;
      if (provider === null) {
        const report: LlmInterpretReport = {
          status: "unavailable",
          model: null,
          narrative: null,
          usage: null,
          costUsd: null,
          reason: "LLM-провайдер не настроен (нет LLM_API_KEY/LLM_BASE_URL)",
          generatedAt,
        };
        await store.updateRunManifest(job.runId, { llm: report });
        log.info("llm interpret skipped", { reason: report.reason });
        return { completeness: 1 };
      }

      try {
        // §9.3: модель задачи из каталога/политики; `null` — политика не
        // пропускает ни одну модель, значит шаг честно недоступен.
        const taskModel = options.resolveModel
          ? await options.resolveModel("diagnostics_narrative", job.runId)
          : null;
        if (options.resolveModel && taskModel === null) {
          const report: LlmInterpretReport = {
            status: "unavailable",
            model: null,
            narrative: null,
            usage: null,
            costUsd: null,
            reason: "ни одна модель LLM не проходит политику workspace",
            generatedAt,
          };
          await store.updateRunManifest(job.runId, { llm: report });
          log.warn("llm interpret blocked by llm policy");
          return { completeness: 0 };
        }

        const result = await provider.completeStructured<DiagnosticsNarrative>({
          taskKind: "diagnostics_narrative",
          schemaName: "diagnostics_narrative",
          schema: narrativeSchema,
          messages: [
            {
              role: "system",
              content:
                "Ты SEO-аналитик. Отвечай только по переданным фактам, без домыслов. " +
                "Верни JSON: summary (2–4 предложения), priorities (до 10), risks (до 10).",
            },
            {
              role: "user",
              content: buildPrompt({
                host,
                score: score?.value ?? null,
                findings: findings.map((finding) => ({
                  ruleId: finding.ruleId,
                  severity: finding.severity,
                  url: finding.url,
                })),
                tech: manifest.techChecks ?? null,
                integrations: manifest.integrations ?? null,
                todo: manifest.todo ?? null,
              }),
            },
          ],
          // Модель reasoning-класса: часть бюджета уходит на «размышления»,
          // поэтому 1.2k токенов не хватало и ответ приходил пустым (§9.6).
          options: {
            temperature: 0.2,
            maxTokens: 8_000,
            ...(taskModel ? { model: taskModel } : {}),
          },
          maxRetries: 1,
        });

        const report: LlmInterpretReport = {
          status: "done",
          model: result.completion.model,
          narrative: result.value,
          usage: result.completion.usage,
          costUsd: result.completion.costUsd,
          reason: null,
          generatedAt,
        };
        await store.updateRunManifest(job.runId, { llm: report });
        log.info("llm interpret finished", {
          model: report.model,
          priorities: result.value.priorities.length,
          retries: result.retries,
        });
      } catch (error) {
        const report: LlmInterpretReport = {
          status: "unavailable",
          model: null,
          narrative: null,
          usage: null,
          costUsd: null,
          reason: reasonOf(error),
          generatedAt,
        };
        await store.updateRunManifest(job.runId, { llm: report });
        log.warn("llm interpret degraded to fact-only", { reason: report.reason });
      }

      return { completeness: 1 };
    },
  };
}
