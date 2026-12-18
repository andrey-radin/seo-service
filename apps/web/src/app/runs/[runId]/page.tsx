import Link from "next/link";
import { notFound } from "next/navigation";
import type { Route } from "next";
import { uuidSchema } from "@seo/shared";
import {
  NotFoundError,
  assertProjectAccess,
  crawlPages,
  findings,
  jobs,
  listWorkerHeartbeats,
  runs,
} from "@seo/db";
import { asc, count, eq } from "drizzle-orm";
import { requireUser } from "@/lib/session";
import { getDb, withWorkspace } from "@/lib/db";
import { formatMskDateTime } from "@/lib/datetime";
import { RUN_KIND_LABELS, runToolLabel } from "@/lib/tool-titles";
import AppShell from "@/components/app-shell";
import AutoRefresh from "@/components/auto-refresh";
import EmptyState from "@/components/empty-state";
import GenericManifestSections from "@/components/run-report";
import { StatusBadge } from "@/components/status-badge";
import { jobStepLabel, type RunJobStep } from "@/lib/run-jobs";

export const dynamic = "force-dynamic";

/**
 * Детали запуска (§7): статус, кредиты и человекочитаемая сводка манифеста.
 * Патч v3.8.1 §6: для SERP считается «экономия кредитов» по cacheSource
 * (project/internal_cache — результат не ходил в провайдер); §4 — drifted
 * парсеры; §2 — качество цитирования; §3 — cold-start notes из агрегата.
 */


const CACHE_SOURCE_LABELS: Record<string, string> = {
  fresh: "свежий сбор",
  project: "кэш проекта",
  internal_cache: "кэш workspace (другой проект)",
};

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return isObject(value) ? value : null;
}

function stringList(value: unknown): string[] {
  return asArray(value).filter((item): item is string => typeof item === "string");
}

function Section({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="mt-6 rounded-lg border border-border bg-card p-4 wrap-anywhere">
      <h2 className="text-base font-medium text-muted-foreground">{title}</h2>
      {subtitle && <p className="mt-1 text-xs text-muted-foreground">{subtitle}</p>}
      <div className="mt-3">{children}</div>
    </section>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return <EmptyState>{children}</EmptyState>;
}

function Notes({ items }: { items: string[] }) {
  if (items.length === 0) return null;
  return (
    <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
      {items.map((note, index) => (
        <li key={index}>{note}</li>
      ))}
    </ul>
  );
}

export default async function RunDetailPage({ params }: { params: Promise<{ runId: string }> }) {
  const user = await requireUser();
  const { runId } = await params;
  if (!uuidSchema.safeParse(runId).success) notFound();

  const actor = { userId: user.id, workspaceId: user.workspaceId, role: user.role };
  const data = await withWorkspace(user.workspaceId, async () => {
    const db = getDb();
    const runRows = await db.select().from(runs).where(eq(runs.id, runId)).limit(1);
    const run = runRows[0];
    if (!run) return null;
    try {
      if (run.projectId !== null) {
        await assertProjectAccess(db, actor, run.projectId);
      } else if (run.initiatedBy !== user.id) {
        return null;
      }
    } catch (error) {
      if (error instanceof NotFoundError) return null;
      throw error;
    }

    const [jobRows, workerRows, findingsCount, pagesCount] = await Promise.all([
      db
        .select({
          id: jobs.id,
          kind: jobs.kind,
          status: jobs.status,
          unitIndex: jobs.unitIndex,
          completeness: jobs.completeness,
          lastError: jobs.lastError,
          payload: jobs.payload,
        })
        .from(jobs)
        .where(eq(jobs.runId, run.id))
        .orderBy(asc(jobs.unitIndex), asc(jobs.createdAt)),
      listWorkerHeartbeats(db),
      db.select({ value: count() }).from(findings).where(eq(findings.runId, run.id)),
      db.select({ value: count() }).from(crawlPages).where(eq(crawlPages.runId, run.id)),
    ]);
    return { run, jobRows, workerRows, findingsCount, pagesCount };
  });
  if (!data) notFound();
  const { run, jobRows, workerRows, findingsCount, pagesCount } = data;

  const steps: RunJobStep[] = jobRows.map((job) => ({
    id: job.id,
    kind: job.kind,
    status: job.status,
    unitIndex: job.unitIndex,
    completeness: job.completeness === null ? null : Number(job.completeness),
    toolId: typeof job.payload?.toolId === "string" ? job.payload.toolId : null,
    lastError: job.lastError,
  }));
  const activeRun = run.status === "queued" || run.status === "running" || run.status === "paused";
  const workersAlive = workerRows.some((worker) => !worker.stale);
  const totalFindings = findingsCount[0]?.value ?? 0;
  const crawledPages = pagesCount[0]?.value ?? 0;

  const manifest = isObject(run.manifest) ? run.manifest : {};

  const serpItems = asArray(manifest.serp)
    .map((item) => asRecord(item))
    .filter((item): item is Record<string, unknown> => item !== null)
    .map((item) => ({
      query: typeof item.query === "string" ? item.query : "?",
      engine: typeof item.engine === "string" ? item.engine : "?",
      status: typeof item.status === "string" ? item.status : "?",
      organicPosition: typeof item.organicPosition === "number" ? item.organicPosition : null,
      cached: item.cached === true,
      cacheSource: typeof item.cacheSource === "string" ? item.cacheSource : "fresh",
    }));
  const serpBySource = new Map<string, number>();
  for (const item of serpItems) {
    serpBySource.set(item.cacheSource, (serpBySource.get(item.cacheSource) ?? 0) + 1);
  }
  const fromCache = (serpBySource.get("project") ?? 0) + (serpBySource.get("internal_cache") ?? 0);

  // Один run = unit-джоба на движок: отчёты копятся в manifest.neuroChecks[]
  // (атомарный append); neuroCheck — legacy-ключ одиночных прогонов.
  const neuroChecks = [
    ...asArray(manifest.neuroChecks),
    ...(manifest.neuroCheck !== undefined ? [manifest.neuroCheck] : []),
  ]
    .map((item) => asRecord(item))
    .filter((item): item is Record<string, unknown> => item !== null);
  const neuroMetrics = asRecord(manifest.neuroMetrics);
  const parserCanary = asRecord(manifest.parserCanary);
  const aiBotLogs = asRecord(manifest.aiBotLogs);
  const sessionHealth = asRecord(manifest.neuroSessionHealth);
  const cannibalization = asRecord(manifest.cannibalization);
  const pageDrift = asRecord(manifest.pageDrift);
  const degradations = stringList(run.degradations);

  const title = runToolLabel(run.toolId);
  const duration =
    run.finishedAt && run.createdAt
      ? Math.round((run.finishedAt.getTime() - run.createdAt.getTime()) / 1000)
      : null;

  return (
    <AppShell>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h1 className="min-w-0 text-2xl font-semibold tracking-tight wrap-anywhere text-foreground">
          {title && title !== run.toolId ? title : `Запуск · ${RUN_KIND_LABELS[run.kind] ?? run.kind}`}
        </h1>
        <StatusBadge status={run.status} />
      </div>
      <dl className="mt-4 flex flex-wrap gap-x-8 gap-y-3 border-y border-border py-3 text-sm tabular-nums [&_dt]:text-xs [&_dt]:text-muted-foreground [&_dd]:mt-1 [&_dd]:font-medium">
        <div>
          <dt>Создан</dt>
          <dd><time dateTime={run.createdAt.toISOString()}>{formatMskDateTime(run.createdAt)} МСК</time></dd>
        </div>
        {duration !== null && duration >= 0 && <div><dt>Длительность</dt><dd>{duration} с</dd></div>}
        <div><dt>Потрачено кредитов</dt><dd>{run.creditsUsed}</dd></div>
        <div><dt>В резерве</dt><dd>{run.creditsReserved}</dd></div>
      </dl>

      <AutoRefresh active={activeRun} />

      {degradations.length > 0 && (
        <p className="mt-3 rounded-md border border-warning/30 bg-warning/10 p-3 text-sm wrap-anywhere text-warning">
          Деградации: {degradations.join(", ")}
        </p>
      )}

      {activeRun && !workersAlive && (
        <p className="mt-3 rounded-md border border-warning/30 bg-warning/10 p-3 text-sm text-warning">
          Фоновые воркеры не отвечают — запуск может ждать в очереди. Проверьте, что worker
          запущен (<code>pnpm worker:dev</code>).
        </p>
      )}

      {run.projectId !== null && (
        <nav className="mt-4 flex flex-wrap items-center gap-2 text-sm">
          <span className="text-xs uppercase tracking-wide text-muted-foreground">Проект:</span>
          {(
            [
              ["Обзор", ""],
              ["План работ", "/actions"],
              ["Результаты", "/results"],
              ["Мониторинг", "/monitoring"],
              ["Рекомендации", "/recommendations"],
            ] as const
          ).map(([label, suffix]) => (
            <Link
              key={label}
              href={`/projects/${run.projectId}${suffix}` as Route}
              className="rounded-full border border-border px-3 py-1 text-muted-foreground hover:border-success/50 hover:text-success"
            >
              {label}
            </Link>
          ))}
          {totalFindings > 0 && (
            <span className="ml-1 text-xs text-muted-foreground">
              · находок по прогону: {totalFindings}
            </span>
          )}
        </nav>
      )}

      {steps.length > 0 && (
        <Section
          title="Шаги запуска"
          subtitle={
            crawledPages > 0
              ? `Собрано страниц: ${crawledPages}. Статусы обновляются автоматически.`
              : "Статусы обновляются автоматически."
          }
        >
          <ol className="space-y-2">
            {steps.map((step) => (
              <li key={step.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm wrap-anywhere">
                <StatusBadge status={step.status} />
                <span className="flex-auto text-foreground/90">{jobStepLabel(step)}</span>
                {step.completeness !== null && step.completeness > 0 && step.completeness < 1 && (
                  <span className="text-xs text-muted-foreground">
                    {Math.round(step.completeness * 100)}%
                  </span>
                )}
                {step.lastError && (
                  <span className="w-full text-xs text-danger">
                    {step.lastError}
                  </span>
                )}
              </li>
            ))}
          </ol>
        </Section>
      )}

      {Array.isArray(manifest.serp) && <Section
        title="SERP: источники результатов"
        subtitle="Результаты из кэша проекта или рабочего пространства не расходуют кредиты."
      >
        {serpItems.length === 0 ? (
          <Empty>Данных о позициях нет.</Empty>
        ) : (
          <div>
            <p className="text-sm text-foreground/80">
              Запросов: {serpItems.length}
              {fromCache > 0 && (
                <span className="ml-2 rounded bg-success/10 px-2 py-0.5 text-xs font-medium text-success">
                  экономия кредитов: {fromCache} из кэша
                </span>
              )}
            </p>
            <ul className="mt-2 space-y-1 text-xs text-muted-foreground">
              {[...serpBySource.entries()].map(([source, count]) => (
                <li key={source}>
                  {CACHE_SOURCE_LABELS[source] ?? source}: {count}
                </li>
              ))}
            </ul>
            <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[560px] text-left text-sm">
              <thead>
                <tr className="border-b border-border text-xs uppercase text-muted-foreground">
                  <th className="py-2 pr-4">Запрос</th>
                  <th className="py-2 pr-4">Движок</th>
                  <th className="py-2 pr-4">Позиция</th>
                  <th className="py-2">Источник</th>
                </tr>
              </thead>
              <tbody>
                {serpItems.slice(0, 50).map((item, index) => (
                  <tr key={index} className="border-b border-border">
                    <td className="py-1.5 pr-4 text-foreground/90">{item.query}</td>
                    <td className="py-1.5 pr-4 text-muted-foreground">{item.engine}</td>
                    <td className="py-1.5 pr-4 text-muted-foreground">
                      {item.status === "ok" ? (item.organicPosition ?? "—") : item.status}
                    </td>
                    <td className="py-1.5 text-xs">
                      <span
                        className={`rounded px-1.5 py-0.5 ${
                          item.cacheSource === "internal_cache"
                            ? "bg-success/10 text-success"
                            : item.cacheSource === "project"
                              ? "bg-info/10 text-info"
                              : "bg-muted text-muted-foreground"
                        }`}
                      >
                        {CACHE_SOURCE_LABELS[item.cacheSource] ?? item.cacheSource}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          </div>
        )}
      </Section>}

      {neuroChecks.length > 0 && (
        <Section
          title="Нейро-проверки"
          subtitle="Качество цитирования: эвристика плюс LLM-оценка по квоте. При серии повторов — доля попаданий с доверительным интервалом."
        >
          {neuroChecks.map((report, index) => (
            <div key={index} className={index > 0 ? "mt-4 border-t border-border pt-3" : ""}>
              {asArray(report.engines).length > 0 && (
                <p className="mb-1 text-xs text-muted-foreground">
                  Движки: {asArray(report.engines).join(", ")}
                  {typeof report.repeats === "number" && report.repeats > 1
                    ? ` · повторов на промпт: ${report.repeats}`
                    : ""}
                </p>
              )}
              <Notes items={stringList(report.notes)} />
            </div>
          ))}
        </Section>
      )}

      {neuroMetrics !== null && (
        <Section
          title="Нейро-агрегат"
          subtitle="При малом числе проверок агрегат помечает холодный старт — выводы преждевременны."
        >
          <Notes items={stringList(neuroMetrics.notes)} />
        </Section>
      )}

      {parserCanary !== null && (
        <Section
          title="Canary парсеров"
          subtitle="Отклонение структуры ответа провайдера более чем на 20% ставит парсер на паузу."
        >
          {asArray(parserCanary.drifted).length > 0 ? (
            <p className="text-sm text-danger">
              Дрейф парсеров: {asArray(parserCanary.drifted).join(", ")} — новые проверки на
              паузе до обновления селекторов.
            </p>
          ) : (
            <p className="text-sm text-success">Отклонений не найдено: парсеры в порядке.</p>
          )}
          <div className="mt-2">
            <Notes items={stringList(parserCanary.notes)} />
          </div>
        </Section>
      )}

      {sessionHealth !== null && (
        <Section title="Health-check сессий" subtitle="Живость сессий движков нейро-проверок.">
          <p className="text-sm text-foreground/80">
            Проверено: {typeof sessionHealth.checked === "number" ? sessionHealth.checked : "?"} ·
            OK: {typeof sessionHealth.ok === "number" ? sessionHealth.ok : "?"}
          </p>
          <div className="mt-2">
            <Notes items={stringList(sessionHealth.notes)} />
          </div>
        </Section>
      )}

      {aiBotLogs !== null && (
        <Section
          title="AI-боты в логах"
          subtitle="Сканирование access-лога на визиты AI-ботов, без расхода кредитов."
        >
          <p className="text-sm text-foreground/80">
            Строк: {typeof aiBotLogs.totalLines === "number" ? aiBotLogs.totalLines : "?"} ·
            совпало: {typeof aiBotLogs.matchedLines === "number" ? aiBotLogs.matchedLines : "?"}
          </p>
          {Array.isArray(aiBotLogs.byBot) && aiBotLogs.byBot.length > 0 ? (
            <ul className="mt-2 space-y-1 text-sm text-muted-foreground">
              {asArray(aiBotLogs.byBot)
                .map((row) => asRecord(row))
                .filter((row): row is Record<string, unknown> => row !== null)
                .slice(0, 10)
                .map((row, index) => (
                  <li key={index}>
                    {typeof row.bot === "string" ? row.bot : "?"}:{" "}
                    {typeof row.hits === "number" ? row.hits : "?"} (
                    {typeof row.uniqueIps === "number" ? row.uniqueIps : "?"} IP)
                  </li>
                ))}
            </ul>
          ) : null}
          <div className="mt-2">
            <Notes items={stringList(aiBotLogs.notes)} />
          </div>
        </Section>
      )}

      {cannibalization !== null && (
        <Section
          title="Каннибализация и keymap"
          subtitle="Конфликты URL по запросам + реестр «страница ↔ ключи» из позиций и target-назначений."
        >
          <p className="text-sm text-foreground/80">
            Фраз в окне: {typeof cannibalization.keywordsScanned === "number" ? cannibalization.keywordsScanned : "?"} ·
            с конфликтами: {typeof cannibalization.keywordsWithConflicts === "number" ? cannibalization.keywordsWithConflicts : "?"} ·
            задач в TO DO: {isObject(cannibalization.todo) && typeof cannibalization.todo.persisted === "number" ? cannibalization.todo.persisted : "?"}
          </p>
          {asArray(cannibalization.conflicts).length > 0 && (
            <ul className="mt-2 space-y-1 text-sm text-muted-foreground">
              {asArray(cannibalization.conflicts)
                .map((item) => asRecord(item))
                .filter((item): item is Record<string, unknown> => item !== null)
                .slice(0, 20)
                .map((conflict, index) => (
                  <li key={index}>
                    <span className="font-medium text-foreground/90">
                      {typeof conflict.phrase === "string" && conflict.phrase !== ""
                        ? `«${conflict.phrase}»`
                        : "?"}
                    </span>{" "}
                    <span className="text-xs text-muted-foreground">
                      {conflict.kind === "multi_url"
                        ? "несколько URL в ТОП"
                        : conflict.kind === "ranking_switch"
                          ? "смена лидера"
                          : conflict.kind === "multi_target"
                            ? "конфликт target"
                            : String(conflict.kind ?? "")}
                    </span>
                    {typeof conflict.detail === "string" && conflict.detail !== "" && (
                      <span className="text-muted-foreground"> — {conflict.detail}</span>
                    )}
                  </li>
                ))}
            </ul>
          )}
          {isObject(cannibalization.keymap) && asArray(cannibalization.keymap.entries).length > 0 && (
            <div className="mt-4">
              <p className="text-xs font-medium uppercase text-muted-foreground">
                Keymap: страниц {typeof cannibalization.keymap.pagesMapped === "number" ? cannibalization.keymap.pagesMapped : "?"} ·
                ключей {typeof cannibalization.keymap.keywordsMapped === "number" ? cannibalization.keymap.keywordsMapped : "?"}
              </p>
              <div className="mt-2 overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-border text-xs uppercase text-muted-foreground">
                    <th className="py-2 pr-4">Страница</th>
                    <th className="py-2">Ключи</th>
                  </tr>
                </thead>
                <tbody>
                  {asArray(cannibalization.keymap.entries)
                    .map((item) => asRecord(item))
                    .filter((item): item is Record<string, unknown> => item !== null)
                    .slice(0, 50)
                    .map((entry, index) => (
                      <tr key={index} className="border-b border-border align-top">
                        <td className="max-w-[280px] truncate py-1.5 pr-4 text-foreground/90" title={typeof entry.url === "string" ? entry.url : ""}>
                          {typeof entry.url === "string" ? entry.url : "?"}
                        </td>
                        <td className="py-1.5 text-xs text-muted-foreground">
                          {asArray(entry.keywords)
                            .map((keyword) => asRecord(keyword))
                            .filter((keyword): keyword is Record<string, unknown> => keyword !== null)
                            .map((keyword) => {
                              const phrase = typeof keyword.phrase === "string" ? keyword.phrase : "?";
                              const position = typeof keyword.position === "number" ? keyword.position : null;
                              const marks = [
                                keyword.inSerpTop === true ? "SERP" : null,
                                keyword.isPrimaryTarget === true ? "primary" : keyword.isTarget === true ? "target" : null,
                              ].filter(Boolean).join("+");
                              return `${phrase}${position !== null ? ` (#${position})` : ""}${marks ? ` [${marks}]` : ""}`;
                            })
                            .join("; ")}
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
              </div>
            </div>
          )}
          <div className="mt-2">
            <Notes items={stringList(cannibalization.notes)} />
          </div>
        </Section>
      )}

      {pageDrift !== null && (
        <Section
          title="Дрифт страниц"
          subtitle="Сравнение живых страниц с baseline-снимком публикации: title, canonical, H1, объём, noindex."
        >
          <p className="text-sm text-foreground/80">
            Проверено: {typeof pageDrift.checked === "number" ? pageDrift.checked : "?"} ·
            без baseline: {typeof pageDrift.skipped === "number" ? pageDrift.skipped : "?"} ·
            с изменениями: {typeof pageDrift.drifted === "number" ? pageDrift.drifted : "?"}
          </p>
          {asArray(pageDrift.pages)
            .map((item) => asRecord(item))
            .filter((item): item is Record<string, unknown> => item !== null)
            .filter((page) => asArray(page.changes).length > 0 || typeof page.error === "string")
            .slice(0, 30)
            .map((page, index) => (
              <div key={index} className="mt-3 border-t border-border pt-2 text-sm">
                <p className="font-medium text-foreground/90">
                  {typeof page.slug === "string" && page.slug !== "" ? page.slug : typeof page.url === "string" ? page.url : "?"}
                </p>
                {typeof page.error === "string" && page.error !== "" && (
                  <p className="text-xs text-warning">{page.error}</p>
                )}
                <ul className="mt-1 space-y-0.5 text-xs text-muted-foreground">
                  {asArray(page.changes)
                    .map((item) => asRecord(item))
                    .filter((item): item is Record<string, unknown> => item !== null)
                    .map((change, changeIndex) => (
                      <li key={changeIndex}>
                        {typeof change.field === "string" ? change.field : "?"}:{" "}
                        <span className="text-muted-foreground">{String(change.was ?? "").slice(0, 80)}</span>
                        {" → "}
                        <span className="text-foreground/90">{String(change.now ?? "").slice(0, 80)}</span>
                      </li>
                    ))}
                </ul>
              </div>
            ))}
        </Section>
      )}

      <GenericManifestSections manifest={manifest} />
    </AppShell>
  );
}
