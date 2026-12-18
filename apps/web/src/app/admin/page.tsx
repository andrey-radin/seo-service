import { eq, sql } from "drizzle-orm";
import { getDb, withSystem, withWorkspace } from "@/lib/db";
import { requireAdmin } from "@/lib/session";
import { hasCloudSearchKey } from "@seo/shared";
import { serverEnv } from "@/lib/server-env";
import { formatMskDateTime } from "@/lib/datetime";
import {
  getActiveScoringConfig,
  jobs,
  jobsArchive,
  listAuditLog,
  listWorkerHeartbeats,
  providerBudgets,
} from "@seo/db";
import { Card } from "@/components/ui/card";

export const dynamic = "force-dynamic";

/**
 * §25 «System & health»: обзорный экран Admin UI.
 *
 * Честный статус без выдумок: что реально есть в БД/окружении — показываем,
 * чего нет — пишем «не настроено». Секретов (ключей, ciphertext) здесь нет.
 */

const JOB_STATUS_LABELS: Record<string, string> = {
  queued: "В очереди",
  running: "Выполняется",
  paused: "Пауза",
  done: "Готово",
  failed: "Ошибка",
  dead: "Мёртвые (DLQ)",
  cancelled: "Отменено",
};

const HEARTBEAT_STALE_SECONDS = 90;

/** Сводки по очередям: живая очередь jobs + архив. */
async function queueSummary() {
  return withSystem(async () => {
    const db = getDb();
    const jobsByStatus = await db
      .select({ status: jobs.status, count: sql<number>`count(*)::int` })
      .from(jobs)
      .groupBy(jobs.status);
    const archiveCount = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(jobsArchive);
    const deadCount = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(jobs)
      .where(eq(jobs.status, "dead"));

  const byStatus: Record<string, number> = Object.fromEntries(
    jobsByStatus.map((row) => [row.status, row.count]),
  );

  return {
    byStatus,
    archive: archiveCount[0]?.count ?? 0,
    dead: deadCount[0]?.count ?? 0,
  };
  });
}

/** Бюджеты провайдеров текущего workspace. */
async function budgets(workspaceId: string) {
  return withWorkspace(workspaceId, async () => {
    const db = getDb();
    const rows = await db
      .select()
      .from(providerBudgets)
      .where(eq(providerBudgets.workspaceId, workspaceId))
      .orderBy(providerBudgets.provider, providerBudgets.period);
    return rows.map((row) => ({
      provider: row.provider,
      period: row.period,
      limit: row.limitAmount,
      used: row.usedAmount,
      reserved: row.reservedAmount,
      currency: row.currency,
      hardStop: row.hardStop,
      resetAt: row.resetAt.toISOString(),
    }));
  });
}

export default async function AdminOverviewPage() {
  const user = await requireAdmin();
  const env = serverEnv();

  const [[workers, audit, scoring], queue, budgetRows] = await Promise.all([
    withSystem(async () => {
      const db = getDb();
      const workers = await listWorkerHeartbeats(db, HEARTBEAT_STALE_SECONDS);
      const audit = await listAuditLog(db, { limit: 10 });
      const scoring = await getActiveScoringConfig(db);
      return [workers, audit, scoring] as const;
    }),
    queueSummary(),
    budgets(user.workspaceId),
  ]);

  const integrationStatus = [
    { name: "Yandex Search API (cloud)", enabled: hasCloudSearchKey(env) },
    { name: "Yandex Cloud Wordstat", enabled: Boolean(env.YANDEX_CLOUD_WORDSTAT_API_KEY && env.YANDEX_CLOUD_WORDSTAT_FOLDER_ID) },
    { name: "Google PSI", enabled: Boolean(env.GOOGLE_PSI_API_KEY) },
    {
      name: "Google Search Console (OAuth)",
      enabled: Boolean(
        env.GSC_SITE_URL
        && (env.GSC_ACCESS_TOKEN || (env.GSC_REFRESH_TOKEN && env.GOOGLE_OAUTH_CLIENT_ID && env.GOOGLE_OAUTH_CLIENT_SECRET)),
      ),
    },
    { name: "Индексация (IndexNow)", enabled: Boolean(env.INDEXNOW_KEY) },
    { name: "LLM (OpenCode Go / API)", enabled: Boolean(env.LLM_BASE_URL || env.OPENCODE_GO_BASE_URL) },
  ];

  const activeWorkers = workers.filter((w) => !w.stale).length;
  // Мёртвые heartbeat-записи копятся вечно — показываем только свежие (24ч)
  // и активные, остальные прячем за счётчиком.
  const DAY_MS = 24 * 60 * 60 * 1000;
  const now = Date.now();
  const visibleWorkers = workers.filter(
    (w) => !w.stale || now - w.lastSeenAt.getTime() < DAY_MS,
  );
  const hiddenWorkers = workers.length - visibleWorkers.length;
  const integrationsOn = integrationStatus.filter((i) => i.enabled).length;
  const deadJobs = queue.dead;
  const kpis = [
    {
      label: "Воркеры активны",
      value: `${activeWorkers}/${workers.length}`,
      tone: activeWorkers === 0 ? "text-danger" : "text-success",
    },
    {
      label: "Мёртвых в DLQ",
      value: String(deadJobs),
      tone: deadJobs > 0 ? "text-danger" : "text-foreground/90",
    },
    {
      label: "Интеграций настроено",
      value: `${integrationsOn}/${integrationStatus.length}`,
      tone: "text-foreground/90",
    },
    {
      label: "Скоринг-конфиг",
      value: scoring ? scoring.version : "—",
      tone: "text-foreground/90",
    },
  ];

  return (
    <>
      <h1 className="text-2xl font-semibold tracking-tight text-foreground">Обзор системы</h1>
      <p className="mt-2 max-w-3xl text-sm text-muted-foreground">
        Состояние воркеров, очередей, миграций и бюджетов. Это диагностический
        экран: показываем только то, что реально есть в БД и окружении.
      </p>

      {/* KPI-плитки в стиле AutoSEO Admin */}
      <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {kpis.map((kpi) => (
          <Card key={kpi.label} className="rounded-lg border border-border bg-card p-4">
            <div className="text-xs text-muted-foreground">{kpi.label}</div>
            <div className={`mt-1 text-2xl font-semibold ${kpi.tone}`}>{kpi.value}</div>
          </Card>
        ))}
      </div>

      {/* Workers */}
      <section className="mt-6 rounded-lg border border-border bg-card p-4">
        <h2 className="text-base font-medium text-muted-foreground">Воркеры</h2>
        {workers.length === 0 ? (
          <p className="mt-3 text-sm text-muted-foreground">
            Воркеры не подключены. Запустите процесс, который шлёт heartbeat
            (worker), и он появится здесь.
          </p>
        ) : visibleWorkers.length === 0 ? (
          <p className="mt-3 text-sm text-muted-foreground">
            Активных воркеров нет{hiddenWorkers > 0 ? ` · скрыто старых записей: ${hiddenWorkers}` : ""}.
          </p>
        ) : (
          <>
          <ul className="mt-3 divide-y divide-border">
            {visibleWorkers.map((worker) => (
              <li key={worker.workerId} className="flex items-center justify-between py-2 text-sm">
                <div>
                  <span className="font-mono text-foreground/90">{worker.workerId}</span>
                  <span className="ml-2 text-muted-foreground">
                    {worker.lane} · v{worker.version}
                  </span>
                </div>
                <span className={worker.stale ? "text-danger" : "text-success"}>
                  {worker.stale ? "нет сигнала" : `активен · ${formatMskDateTime(worker.lastSeenAt)}`}
                </span>
              </li>
            ))}
          </ul>
          {hiddenWorkers > 0 && (
            <p className="mt-2 text-xs text-muted-foreground">
              Скрыто старых записей (нет сигнала &gt;24ч): {hiddenWorkers}
            </p>
          )}
          </>
        )}
      </section>

      {/* Queue / DLQ */}
      <section className="mt-6 rounded-lg border border-border bg-card p-4">
        <h2 className="text-base font-medium text-muted-foreground">Очередь и DLQ</h2>
        {Object.keys(queue.byStatus).length === 0 ? (
          <p className="mt-3 text-sm text-muted-foreground">В очереди пусто.</p>
        ) : (
          <ul className="mt-3 space-y-1">
            {Object.entries(queue.byStatus).map(([status, count]) => (
              <li key={status} className="flex items-center justify-between text-sm">
                <span className="text-foreground/80">{JOB_STATUS_LABELS[status] ?? status}</span>
                <span className={status === "dead" ? "font-semibold text-danger" : "text-muted-foreground"}>
                  {count}
                </span>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-3 text-xs text-muted-foreground">
          Мёртвых заданий в очереди: {queue.dead} · заданий в архиве: {queue.archive}. DLQ — это
          задания в статусе «мёртвые» (исчерпаны повторы). Они не потеряны: лежат в{" "}
          <code>jobs</code> и могут быть разобраны на вкладке «Очередь», а завершённые уходят в{" "}
          <code>jobs_archive</code>.
        </p>
      </section>

      {/* Migrations */}
      <section className="mt-6 rounded-lg border border-border bg-card p-4">
        <h2 className="text-base font-medium text-muted-foreground">Схема БД</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          Миграции и RLS-проверки выполняются отдельным deployment-runner.
          Runtime имеет только права на данные и не читает журнал миграций.
        </p>
        <p className="mt-3 text-sm text-foreground/80">
          Активный скоринг-конфиг:{" "}
          <span className="font-semibold">{scoring ? scoring.version : "не задан"}</span>
        </p>
      </section>

      {/* Budgets */}
      <section className="mt-6 rounded-lg border border-border bg-card p-4">
        <h2 className="text-base font-medium text-muted-foreground">Бюджеты провайдеров</h2>
        {budgetRows.length === 0 ? (
          <p className="mt-3 text-sm text-muted-foreground">Бюджеты для этого workspace не заданы.</p>
        ) : (
          <ul className="mt-3 divide-y divide-border">
            {budgetRows.map((budget) => {
              const percent =
                budget.limit > 0 ? Math.round((budget.used / budget.limit) * 100) : 0;
              const nearLimit = budget.limit > 0 && budget.used / budget.limit >= 0.9;
              return (
                <li key={`${budget.provider}-${budget.period}`} className="flex items-center justify-between py-2 text-sm">
                  <div>
                    <span className="text-foreground/90">{budget.provider}</span>
                    <span className="ml-2 text-muted-foreground">{budget.period}</span>
                  </div>
                  <span className={nearLimit ? "font-semibold text-danger" : "text-muted-foreground"}>
                    {`${budget.used} / ${budget.limit} ${budget.currency} (${percent}%)`}
                    {budget.hardStop ? " · hard stop" : ""}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* Integrations (env status only) */}
      <section className="mt-6 rounded-lg border border-border bg-card p-4">
        <h2 className="text-base font-medium text-muted-foreground">Интеграции (статус окружения)</h2>
        <ul className="mt-3 space-y-2">
          {integrationStatus.map((integration) => (
            <li key={integration.name} className="flex items-center justify-between text-sm">
              <span className="text-foreground/80">{integration.name}</span>
              <span className={integration.enabled ? "text-success" : "text-muted-foreground"}>
                {integration.enabled ? "настроено" : "не настроено"}
              </span>
            </li>
          ))}
        </ul>
      </section>

      {/* Recent audit */}
      <section className="mt-6 rounded-lg border border-border bg-card p-4">
        <h2 className="text-base font-medium text-muted-foreground">Последние действия (журнал)</h2>
        {audit.length === 0 ? (
          <p className="mt-3 text-sm text-muted-foreground">Журнал пуст.</p>
        ) : (
          <ul className="mt-3 divide-y divide-border">
            {audit.map((entry) => (
              <li key={entry.id} className="py-2 text-sm">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-xs text-muted-foreground">{entry.action}</span>
                  <span className="text-xs text-muted-foreground">
                    {formatMskDateTime(entry.createdAt)}
                  </span>
                </div>
                <div className="mt-0.5 text-xs text-muted-foreground">
                  объект: {entry.target}
                  {entry.userId ? ` · пользователь: ${entry.userId}` : ""}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
