import Link from "next/link";
import { Suspense } from "react";
import { z } from "zod";
import { notFound } from "next/navigation";
import type { Route } from "next";
import {
  NotFoundError,
  getLatestRunWithFindings,
  getLatestRunWithScores,
  getProjectDomain,
  getRunJobContext,
  listAiChecks,
  assertProjectAccess,
  listFindingGroups,
  listFindingUrls,
  listPositionSnapshots,
  listTrafficDaily,
  listNeuroEngineHealth,
  listNeuroMetricsDaily,
  listProjectClusters,
  listProjectCompetitors,
  listProjectKeywordSets,
  listProjectReports,
  listProjectRuns,
  listContentSchedules,
  listRunScores,
  listTodoTasks,
} from "@seo/db";
import { requireUser } from "@/lib/session";
import { aggregateNeuroSources, NEURO_SOURCE_TYPE_LABELS } from "@seo/neuro";
import { getDb, withWorkspace } from "@/lib/db";
import { buildProjectKpiSummary } from "@/lib/project-kpi";
import { buildProjectAuditOverview } from "@/lib/project-audit-overview";
import { buildOnboardingSteps } from "@/lib/onboarding";
import { formatMskDate, formatMskDateTime } from "@/lib/datetime";
import EmptyState from "@/components/empty-state";
import FindingsPanel from "@/components/findings-panel";
import PageCardLink from "@/components/page-card-link";
import { Card } from "@/components/ui/card";

export const dynamic = "force-dynamic";

const SCORE_LABELS: Record<string, string> = {
  seo: "SEO",
  geo: "GEO",
  aeo: "AEO",
  a11y: "Доступность",
  perf: "Производительность",
  neuro: "Нейро",
  text: "Текст",
  optimization: "Оптимизация",
};

const SEVERITY_ORDER = ["critical", "warning", "info"] as const;

const TODO_STATUS_LABELS: Record<string, string> = {
  open: "открыта",
  in_progress: "в работе",
  done: "выполнена",
  ignored: "игнорируется",
  resolved_auto: "закрыта автоматически",
};

function Section({
  id,
  title,
  subtitle,
  children,
}: {
  id?: string;
  title: string;
  subtitle?: string;
  children: React.ReactNode;
}) {
  return (
    <section id={id} tabIndex={id ? -1 : undefined} className="mt-6 scroll-mt-20 rounded-xl border border-border bg-card p-5">
      <h2 className="text-base font-semibold text-foreground">{title}</h2>
      {subtitle && <p className="mt-1 text-xs text-muted-foreground">{subtitle}</p>}
      <div className="mt-3">{children}</div>
    </section>
  );
}

/** KPI-плитка: крупное tabular-число, подпись и сноска с дельтой. */
function KpiCard({
  label,
  value,
  children,
}: {
  label: string;
  value: string;
  children?: React.ReactNode;
}) {
  return (
    <Card className="rounded-xl border border-border bg-card p-4">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-1.5 text-2xl font-semibold tracking-tight text-foreground tabular-nums">{value}</div>
      <div className="mt-2 text-xs text-muted-foreground">{children}</div>
    </Card>
  );
}

/** Дельта к прошлому окну: рост — зелёный pill, падение — красный, ноль/н/д — нейтрально. */
function Delta({ value }: { value: number | null }) {
  if (value === null) return <>сравнение н/д</>;
  const cls = value > 0 ? "bg-success/10 text-success" : value < 0 ? "bg-danger/10 text-danger" : "bg-muted text-muted-foreground";
  return (
    <span className={`inline-flex rounded px-1.5 py-0.5 text-[11px] font-medium tabular-nums ${cls}`}>
      {value > 0 ? "+" : ""}
      {metric(value, 1)}% к прошлому окну
    </span>
  );
}

/** Якоря разделов обзора проекта — липкая строка-чипы для длинной страницы. */
const PROJECT_SECTIONS = [
  { id: "actions", label: "Действия" },
  { id: "kpi", label: "KPI" },
  { id: "scores", label: "Оценки" },
  { id: "todo", label: "TO DO" },
  { id: "findings", label: "Находки" },
  { id: "semantics", label: "Семантика" },
  { id: "neuro", label: "Нейро" },
  { id: "sources", label: "Источники" },
  { id: "competitors", label: "Конкуренты" },
  { id: "results", label: "Результаты" },
] as const;

/** Кольцо health-score в стиле AutoSEO: SVG circle с процентной обводкой. */
function HealthRing({ value, color }: { value: number | null; color: string }) {
  const radius = 52;
  const circumference = 2 * Math.PI * radius;
  const filled = value === null ? 0 : (Math.max(0, Math.min(100, value)) / 100) * circumference;
  return (
    <svg viewBox="0 0 120 120" className="h-28 w-28 shrink-0">
      <circle cx="60" cy="60" r={radius} fill="none" stroke="var(--muted)" strokeWidth="10" />
      <circle
        cx="60"
        cy="60"
        r={radius}
        fill="none"
        stroke={color}
        strokeWidth="10"
        strokeLinecap="round"
        strokeDasharray={`${filled} ${circumference - filled}`}
        transform="rotate(-90 60 60)"
      />
      <text x="60" y="58" textAnchor="middle" className="fill-foreground text-2xl font-semibold tabular-nums">
        {value ?? "—"}
      </text>
      <text x="60" y="76" textAnchor="middle" className="fill-muted-foreground text-[9px]">
        SITE HEALTH
      </text>
    </svg>
  );
}

const SCORE_COLORS: Record<string, string> = {
  seo: "#10b981",
  geo: "#3b82f6",
  aeo: "#8b5cf6",
  a11y: "#f59e0b",
  perf: "#06b6d4",
  neuro: "#ec4899",
  text: "#2dd4bf",
  optimization: "#a3e635",
};

function percent(value: number | null): string {
  if (value === null) return "н/д";
  return `${Math.round(value * 1000) / 10}%`;
}

/** Спека neuro-sentiment: тональность из breakdown.sentiment дневного агрегата. */
function sentimentSummary(
  breakdown: Record<string, unknown>,
): { score: number; negativeShare: number | null } | null {
  const raw = breakdown.sentiment;
  if (typeof raw !== "object" || raw === null) return null;
  const sentiment = raw as Record<string, unknown>;
  if (typeof sentiment.avgScore !== "number") return null;
  if (typeof sentiment.scored !== "number" || sentiment.scored === 0) return null;
  return {
    score: sentiment.avgScore,
    negativeShare:
      typeof sentiment.negativeShare === "number" ? sentiment.negativeShare : null,
  };
}

/**
 * Патч v3.8.1 §3: холодный старт — меньше 12 проверок на движок
 * (COLD_START_MIN_CHECKS из @seo/neuro/aggregate); метрики не репрезентативны.
 */
const COLD_START_MIN_CHECKS = 12;

/** Патч v3.8.1 §2: сегменты диаграммы «Качество упоминаний» (ai_checks.citation_quality). */
const QUALITY_SEGMENTS: Array<{ key: string; label: string; color: string }> = [
  { key: "primary_source", label: "основной источник", color: "#10b981" },
  { key: "listed_among_others", label: "в списке источников", color: "#3b82f6" },
  { key: "passing_mention", label: "упоминание без ссылки", color: "#f59e0b" },
  { key: "negative", label: "негативное", color: "#ef4444" },
];

/** Полоса «Качество упоминаний»: доли primary_source / listed / passing / negative. */
function QualityBar({ counts }: { counts: Record<string, number> | null }) {
  const entries = QUALITY_SEGMENTS.map((segment) => ({
    ...segment,
    value: counts?.[segment.key] ?? 0,
  }));
  const total = entries.reduce((sum, entry) => sum + entry.value, 0);
  if (total === 0) {
    return <span className="text-xs text-muted-foreground">нет данных</span>;
  }
  const parts = entries
    .filter((entry) => entry.value > 0)
    .map((entry) => `${entry.label}: ${entry.value}/${total}`);
  return (
    <div>
      <div className="flex h-2 w-full overflow-hidden rounded-full bg-muted">
        {entries
          .filter((entry) => entry.value > 0)
          .map((entry) => (
            <div
              key={entry.key}
              title={`${entry.label}: ${entry.value}/${total}`}
              style={{
                backgroundColor: entry.color,
                width: `${Math.round((entry.value / total) * 1000) / 10}%`,
              }}
            />
          ))}
      </div>
      <p className="mt-1 text-[11px] leading-tight text-muted-foreground">{parts.join(" · ")}</p>
    </div>
  );
}

/** «1 фраза», «3 фразы», «11 фраз» — иначе в таблицах читается криво. */
function phrases(count: number): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return `${count} фраза`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${count} фразы`;
  return `${count} фраз`;
}

function metric(value: number | null, digits = 0): string {
  if (value === null || !Number.isFinite(value)) return "н/д";
  return new Intl.NumberFormat("ru-RU", { maximumFractionDigits: digits }).format(value);
}

export default async function ProjectPage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;
  const user = await requireUser();

  let data;
  try {
    data = await withWorkspace(user.workspaceId, async () => {
      const db = getDb();
      // Access is checked by the project layout; keep data reads sequential.
      const runs = await listProjectRuns(db, projectId, 20);
      const keywordSets = await listProjectKeywordSets(db, projectId);
      const clusters = await listProjectClusters(db, projectId, 10);
      const todo = await listTodoTasks(db, projectId);
      const reports = await listProjectReports(db, projectId, 20);
      const competitors = await listProjectCompetitors(db, projectId);
      const neuro = await listNeuroMetricsDaily(db, { projectId, limit: 200 });
      const neuroHealth = await listNeuroEngineHealth(db);
      const findingsRun = await getLatestRunWithFindings(db, projectId);
      const scoresRun = await getLatestRunWithScores(db, projectId);
      const findings = findingsRun ? await listFindingGroups(db, findingsRun.id) : [];
      const latestScores = scoresRun ? await listRunScores(db, scoresRun.id) : [];
      const now = new Date();
      const to = now.toISOString().slice(0, 10);
      const from = new Date(now.getTime() - 56 * 86_400_000).toISOString().slice(0, 10);
      const traffic = await listTrafficDaily(db, projectId, { from, to, source: "metrika" });
      const positions = await listPositionSnapshots(db, { projectId, windowDays: 56, now });
      const onboardingSchedules = await listContentSchedules(db, {
        userId: user.id,
        workspaceId: user.workspaceId,
        role: user.role,
      }, {
        projectId,
        kinds: ["monitoring", "neuro_monitoring", "digest_weekly"],
        limit: 100,
      });
      const monitoringRun = runs.find((run) => run.toolId === "monitoring" && ["done", "partial"].includes(run.status));
      const monitoringContext = monitoringRun ? await getRunJobContext(db, monitoringRun.id) : null;
      const trafficSync = monitoringContext?.manifest.trafficSync as { goals?: Record<string, number> | null } | undefined;
      return {
        runs, keywordSets, clusters, todo, reports, competitors, neuro,
        neuroHealth, findingsRun, scoresRun, findings, latestScores, traffic, positions,
        monitoringGoals: trafficSync?.goals ?? null,
        onboardingSchedules,
      };
    });
  } catch (error) {
    if (error instanceof NotFoundError) notFound();
    throw error;
  }
  const {
    runs, keywordSets, clusters, todo, reports, competitors, neuro,
    neuroHealth, findingsRun, scoresRun, findings, latestScores, traffic, positions, monitoringGoals,
    onboardingSchedules,
  } = data;
  const kpi = buildProjectKpiSummary({ traffic, positions, now: new Date() });
  const onboardingSteps = buildOnboardingSteps(
    {
      hasAudit: findingsRun !== null,
      keywordCount: keywordSets.reduce((sum, set) => sum + set.keywordCount, 0),
      hasNeuro: neuro.length > 0,
      hasPositions: positions.length > 0,
      activeScheduleKinds: onboardingSchedules.map((schedule) => schedule.kind),
    },
    projectId,
  );
  const onboardingDone = onboardingSteps.filter((step) => step.done).length;
  if (monitoringGoals) kpi.traffic.goals = monitoringGoals;

  // Находки и оценки — из последних прогонов, где они реально есть: последним
  // завершённым прогоном может оказаться чат, и секции опустели бы при живых
  // данных. Смешивать прогоны нельзя, поэтому у каждой секции свой запуск.

  const findingsBySeverity = new Map<string, number>();
  for (const finding of findings) {
    for (const level of SEVERITY_ORDER) {
      findingsBySeverity.set(level, (findingsBySeverity.get(level) ?? 0) + finding[level]);
    }
  }
  const runId = findingsRun?.id;
  async function loadUrls(rule: string, filter: string, offset: number) {
    "use server";
    const current = await requireUser();
    if (!runId) return [];
    z.string().min(1).max(256).parse(rule);
    z.enum(["all", ...SEVERITY_ORDER]).parse(filter);
    z.number().int().nonnegative().parse(offset);
    return withWorkspace(current.workspaceId, async () => {
      const db = getDb();
      await assertProjectAccess(db, { userId: current.id, role: current.role, workspaceId: current.workspaceId }, projectId);
      return listFindingUrls(db, projectId, runId, rule, filter, offset);
    });
  }

  // Нейро-метрики: строки идут по возрастанию даты, оставляем последнюю на движок.
  const latestNeuro = new Map<string, (typeof neuro)[number]>();
  for (const row of neuro) latestNeuro.set(row.engine, row);

  const keywordTotal = keywordSets.reduce((sum, set) => sum + set.keywordCount, 0);
  const auditOverview = buildProjectAuditOverview({
    hasAudit: findingsRun !== null,
    critical: findingsBySeverity.get("critical") ?? 0,
    warning: findingsBySeverity.get("warning") ?? 0,
    info: findingsBySeverity.get("info") ?? 0,
  });

  return (
    <>
      <nav
        aria-label="Разделы обзора"
        className="sticky top-2 z-10 -mx-1 flex gap-1.5 overflow-x-auto rounded-lg border border-border bg-background/90 px-1 py-1.5 backdrop-blur"
      >
        {PROJECT_SECTIONS.map((section) => (
          <a
            key={section.id}
            href={`#${section.id}`}
            className="inline-flex min-h-10 shrink-0 items-center rounded-md px-3 text-sm text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-success"
          >
            {section.label}
          </a>
        ))}
      </nav>
      {onboardingDone < onboardingSteps.length && (
        <Section
          title="Запуск проекта"
          subtitle={`Проект настроен на ${Math.round((onboardingDone / onboardingSteps.length) * 100)}% — пройдено ${onboardingDone} из ${onboardingSteps.length} шагов.`}
        >
          <ol className="space-y-2">
            {onboardingSteps.map((step, index) => (
              <li key={step.key} className="flex items-start gap-3">
                <span
                  className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-xs ${
                    step.done ? "bg-success/10 text-success" : "bg-muted text-muted-foreground"
                  }`}
                  aria-hidden="true"
                >
                  {step.done ? "✓" : index + 1}
                </span>
                <div className="min-w-0">
                  {step.done ? (
                    <span className="text-sm text-muted-foreground line-through">{step.title}</span>
                  ) : (
                    <Link href={step.href as Route} className="text-sm font-medium text-success hover:underline">
                      {step.title}
                    </Link>
                  )}
                  <p className="text-xs text-muted-foreground">{step.description}</p>
                </div>
              </li>
            ))}
          </ol>
        </Section>
      )}

      <Section id="actions" title="Быстрые действия" subtitle="Запустите готовую цепочку или откройте рабочий раздел проекта.">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {([
            ["/scenarios/quick_audit", "Быстрый аудит", "Первичная оценка сайта и список проблем."],
            ["/scenarios/full_diagnostics", "Полная диагностика", "Краул, проверки, скоринг, TO DO и отчёт."],
            ["/scenarios/semantics", "Собрать семантику", "Подсказки, Wordstat, лемматизация и группировка."],
            ["/tools/serp_position_check", "Проверить позиции", "Точная проверка запроса и наших URL."],
            [`/projects/${projectId}/content`, "Контент", "План, производство, review и публикация."],
            [`/projects/${projectId}/monitoring`, "Мониторинг", "Динамика аудита, позиции, трафик и нейро."],
            [`/projects/${projectId}/recommendations`, "Возможности роста", "Рекомендации, запросы рядом с топ-10 и вопросы в чат."],
            [`/projects/${projectId}/forecast`, "SEO-прогноз", "Диапазоны кликов, confidence и допущения."],
            [`/projects/${projectId}/chat`, "Чат по проекту", "Ответы по данным проекта со ссылками на источники."],
          ] as const).map(([href, title, description]) => (
            <Link
              key={href}
              href={`${href}${href.startsWith("/scenarios/") || href.startsWith("/tools/") ? `?project=${projectId}` : ""}` as Route}
              className="rounded-xl border border-border p-3 hover:bg-muted"
            >
              <div className="text-sm font-medium text-foreground/90">{title}</div>
              <p className="mt-1 text-xs text-muted-foreground">{description}</p>
            </Link>
          ))}
        </div>
      </Section>

      {/* Hero: health + KPI в одну полосу (стиль AutoSEO). */}
      {(() => {
        const seoScore = latestScores.find((s) => s.kind === "seo" && s.scope === "site");
        const health = seoScore ? Math.round(seoScore.value) : null;
        const ringColor = health === null ? "#a1a1aa" : health >= 80 ? "#10b981" : health >= 50 ? "#f59e0b" : "#ef4444";
        return (
          <Card className="mt-4 rounded-lg border border-border bg-card p-5">
            <p className="mb-4 text-sm font-medium">
              {auditOverview.status === "not-run"
                ? "Завершённых аудитов пока нет."
                : auditOverview.status === "clean"
                  ? "Последний аудит завершён: проблем не найдено."
                  : <a href="#findings" className="underline underline-offset-4">Посмотреть находки последнего аудита</a>}
            </p>
            <div className="flex flex-col items-center gap-5 lg:flex-row">
              <HealthRing value={health} color={ringColor} />
              <div className="grid w-full min-w-0 grid-cols-2 gap-3 [overflow-wrap:anywhere] md:grid-cols-4">
                <div>
                  <div className="text-xs text-muted-foreground">Критичные</div>
                  <div className="text-xl font-semibold tabular-nums text-danger">{auditOverview.critical ?? "—"}</div>
                </div>
                <div>
                  <div className="text-xs text-muted-foreground">Предупреждения</div>
                  <div className="text-xl font-semibold tabular-nums text-warning">{auditOverview.warning ?? "—"}</div>
                </div>
                <div>
                  <div className="text-xs text-muted-foreground">Инфо</div>
                  <div className="text-xl font-semibold tabular-nums text-foreground/80">{auditOverview.info ?? "—"}</div>
                </div>
                <div>
                  <div className="text-xs text-muted-foreground">Фраз в семантике</div>
                  <div className="text-xl font-semibold tabular-nums text-foreground/90">{keywordTotal}</div>
                </div>
                <div>
                  <div className="text-xs text-muted-foreground">TO DO открыто</div>
                  <div className="text-xl font-semibold tabular-nums text-foreground/90">{todo.length}</div>
                </div>
                <div>
                  <div className="text-xs text-muted-foreground">Запусков (последние)</div>
                  <div className="text-xl font-semibold tabular-nums text-foreground/90">{runs.length}</div>
                </div>
                <div>
                  <div className="text-xs text-muted-foreground">Конкурентов</div>
                  <div className="text-xl font-semibold tabular-nums text-foreground/90">{competitors.length}</div>
                </div>
                <div>
                  <div className="text-xs text-muted-foreground">Отчётов</div>
                  <div className="text-xl font-semibold tabular-nums text-foreground/90">{reports.length}</div>
                </div>
              </div>
            </div>
            {/* Мини-полоса оценок по видам аудита */}
            {latestScores.length > 0 && (
              <div className="mt-5 border-t border-border pt-4">
                <div className="flex flex-wrap gap-4">
                  {latestScores.slice(0, 8).map((score) => (
                    <div key={`${score.kind}:${score.scope}:${score.url ?? ""}`} className="min-w-24">
                      <div className="text-[11px] text-muted-foreground">
                        {SCORE_LABELS[score.kind] ?? score.kind}
                      </div>
                      <div className="mt-1 flex items-center gap-2">
                        <div className="h-1.5 w-16 overflow-hidden rounded-full bg-muted">
                          <div
                            className="h-full rounded-full"
                            style={{
                              width: `${Math.max(0, Math.min(100, score.value))}%`,
                              background: SCORE_COLORS[score.kind] ?? "#71717a",
                            }}
                          />
                        </div>
                        <span className="text-sm font-semibold tabular-nums text-foreground/90">{score.value}</span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </Card>
        );
      })()}

      <Section
        id="kpi" title="Бизнес-KPI и поиск"
        subtitle="Метрика и позиции: текущие 28 дней против предыдущих 28. Пустой источник показывается как н/д, а не ноль."
      >
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <KpiCard label="Визиты Метрики" value={metric(kpi.traffic.currentSessions)}>
            <Delta value={kpi.traffic.sessionsDeltaPct} />
          </KpiCard>
          <KpiCard label="Пользователи Метрики" value={metric(kpi.traffic.currentUsers)}>
            <Delta value={kpi.traffic.usersDeltaPct} />
          </KpiCard>
          <KpiCard
            label="Цели Метрики"
            value={Object.keys(kpi.traffic.goals).length === 0 ? "н/д" : metric(Object.values(kpi.traffic.goals).reduce((total, value) => total + value, 0))}
          >
            {Object.entries(kpi.traffic.goals).slice(0, 3).map(([goal, count]) => `${goal}: ${count}`).join(" · ") || "цели не сохранены"}
          </KpiCard>
          <KpiCard
            label="Запросы в ТОП-10"
            value={kpi.positions.top10 === null || kpi.positions.tracked === null ? "н/д" : `${kpi.positions.top10} / ${kpi.positions.tracked}`}
          >
            средняя позиция {metric(kpi.positions.averagePosition, 1)} · рост{" "}
            <span className="text-success">{metric(kpi.positions.improved)}</span> · падение{" "}
            <span className="text-danger">{metric(kpi.positions.declined)}</span>
          </KpiCard>
        </div>
        <p className="mt-3 text-xs text-muted-foreground">{kpi.notes.join(" ")}</p>
      </Section>

      <Section
        id="scores" title="Оценки"
        subtitle={
          scoresRun
            ? `Запуск ${scoresRun.toolId ?? scoresRun.kind} · ${formatMskDate(scoresRun.finishedAt ?? scoresRun.createdAt)}`
            : undefined
        }
      >
        {latestScores.length === 0 ? (
          <EmptyState>Оценок нет: нужен завершённый аудит проекта.</EmptyState>
        ) : (
          <div className="flex flex-wrap gap-3">
            {latestScores.map((score) => (
              <div
                key={`${score.kind}:${score.scope}:${score.url ?? ""}`}
                className="rounded-lg border border-border px-3 py-2"
              >
                <div className="text-xs text-muted-foreground">
                  {SCORE_LABELS[score.kind] ?? score.kind}
                  {score.scope === "page" && score.url ? ` · ${score.url}` : ""}
                </div>
                <div className="text-lg font-semibold text-foreground/90">{score.value}</div>
              </div>
            ))}
          </div>
        )}
      </Section>

      <Section
        id="todo" title="TO DO"
        subtitle={`Открытых задач: ${todo.length}. Сортировка по приоритету. Клик по задаче — список затронутых страниц.`}
      >
        {todo.length === 0 ? (
          <EmptyState>Открытых задач нет — либо аудит не проводился, либо всё закрыто.</EmptyState>
        ) : (
          <ul className="divide-y divide-border">
            {todo.slice(0, 20).map((task) => (
              <li key={task.id} className="py-2">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <div className="text-sm text-foreground/90">{task.titleRu}</div>
                    <div className="mt-1 text-xs text-muted-foreground">
                      {task.ruleId ?? task.scope} · затронуто: {task.affected.length} ·{" "}
                      {TODO_STATUS_LABELS[task.status] ?? task.status}
                    </div>
                  </div>
                  <span className="shrink-0 rounded bg-muted px-2 py-0.5 text-xs text-muted-foreground">
                    приоритет {task.priority}
                  </span>
                </div>
                {task.affected.length > 0 && (
                  <details className="mt-2">
                    <summary className="cursor-pointer text-xs font-medium text-success hover:underline">
                      Список страниц ({task.affected.length})
                    </summary>
                    <ul className="mt-2 max-h-56 space-y-1 overflow-y-auto rounded-lg border border-border bg-muted p-3">
                      {task.affected.map((url, index) => (
                        <li key={index} className="break-all text-xs text-muted-foreground">
                          <PageCardLink projectId={projectId} url={url} external />
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </li>
            ))}
          </ul>
        )}
        <Link href={`/projects/${projectId}/actions` as Route} className="mt-3 inline-block text-sm font-medium text-success hover:underline">
          Открыть план SEO-работ →
        </Link>
      </Section>

      <Section
        id="findings" title="Находки"
        subtitle={
          findingsRun
            ? `Последний завершённый аудит · ${formatMskDateTime(findingsRun.finishedAt ?? findingsRun.createdAt)}`
            : undefined
        }
      >
        {findings.length === 0 ? (
          <EmptyState>{findingsRun ? "На проверенных страницах проблем не найдено." : "Завершённых аудитов пока нет."}</EmptyState>
        ) : (
          <FindingsPanel key={runId} projectId={projectId} findings={findings} loadUrls={loadUrls} />
        )}
      </Section>

      <Section
        id="semantics" title="Семантика"
        subtitle={`Наборов: ${keywordSets.length}, фраз: ${keywordTotal}.`}
      >
        {keywordSets.length === 0 ? (
          <EmptyState>Наборов фраз нет: запустите «Семантику» или импорт.</EmptyState>
        ) : (
          <ul className="divide-y divide-border">
            {keywordSets.map((set) => (
              <li key={set.id} className="flex items-center justify-between gap-4 py-2">
                <div>
                  <div className="text-sm text-foreground/90">{set.name}</div>
                  <div className="mt-1 text-xs text-muted-foreground">
                    {set.source} · {formatMskDate(set.createdAt)}
                  </div>
                </div>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {phrases(set.keywordCount)}
                </span>
              </li>
            ))}
          </ul>
        )}
        {clusters.length > 0 && (
          <div className="mt-4">
            <h3 className="text-xs font-medium text-muted-foreground">Кластеры</h3>
            <ul className="mt-2 divide-y divide-border">
              {clusters.map((cluster) => (
                <li key={cluster.id} className="flex items-center justify-between gap-4 py-2">
                  <div className="text-sm text-foreground/90">
                    {cluster.method} · {cluster.status}
                  </div>
                  <span className="text-xs text-muted-foreground">
                    {phrases(cluster.itemCount)} · {formatMskDate(cluster.createdAt)}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </Section>

      <Section
        id="neuro" title="Нейро-метрики"
        subtitle="Последняя дата по каждому движку. Полоса — качество упоминаний."
      >
        {latestNeuro.size === 0 ? (
          <EmptyState>
            Данных нет: нейро-мониторинг не запускался (или браузерный движок недоступен).
          </EmptyState>
        ) : (
          <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-left text-sm">
            <thead>
              <tr className="border-b border-border text-muted-foreground">
                <th className="py-2 pr-4">Движок</th>
                <th className="py-2 pr-4">Дата</th>
                <th className="py-2 pr-4">Промптов</th>
                <th className="py-2 pr-4">Упоминания</th>
                <th className="py-2 pr-4">Цитирования</th>
                <th className="py-2 pr-4">Качество упоминаний</th>
                <th className="py-2 pr-4">Тональность</th>
                <th className="py-2">SoV</th>
              </tr>
            </thead>
            <tbody>
              {[...latestNeuro.values()].map((row) => {
                const health = neuroHealth.find((entry) => entry.engine === row.engine);
                const coldStart =
                  row.baseSize > 0 && row.baseSize < COLD_START_MIN_CHECKS;
                return (
                  <tr key={row.engine} className="border-b border-border">
                    <td className="py-2 pr-4">
                      <span className="inline-flex items-center gap-2">
                        {row.engine}
                        {health !== undefined && health.status !== "ok" ? (
                          <span
                            title={
                              health.reason ??
                              `canary: drift ${health.driftPercent ?? "?"}% — требуется обновление селекторов парсера`
                            }
                            className="rounded bg-danger/10 px-1.5 py-0.5 text-[10px] font-medium text-danger"
                          >
                            на паузе
                          </span>
                        ) : null}
                        {coldStart ? (
                          <span
                            title={`Мало проверок (${row.baseSize} < ${COLD_START_MIN_CHECKS}): метрики не репрезентативны, фокус на on-site GEO readiness`}
                            className="rounded bg-warning/10 px-1.5 py-0.5 text-[10px] font-medium text-warning"
                          >
                            холодный старт
                          </span>
                        ) : null}
                      </span>
                    </td>
                    <td className="py-2 pr-4">{row.date}</td>
                    <td className="py-2 pr-4">{row.promptsChecked}</td>
                    <td className="py-2 pr-4">{percent(row.mentionRate)}</td>
                    <td className="py-2 pr-4">{percent(row.citationRate)}</td>
                    <td className="py-2 pr-4">
                      <QualityBar counts={row.citationQualityCounts ?? null} />
                    </td>
                    <td className="py-2 pr-4">
                      {(() => {
                        const sentiment = sentimentSummary(row.breakdown);
                        if (!sentiment) return "—";
                        return (
                          <span title="Средний тон -1..+1 по упоминаниям бренда">
                            {sentiment.score > 0 ? "+" : ""}
                            {sentiment.score.toFixed(2)}
                            {sentiment.negativeShare !== null && sentiment.negativeShare > 0 ? (
                              <span className="ml-1 text-xs text-danger">
                                · негатив {percent(sentiment.negativeShare)}
                              </span>
                            ) : null}
                          </span>
                        );
                      })()}
                    </td>
                    <td className="py-2">{percent(row.sov)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          </div>
        )}
      </Section>

      <Section id="sources" title="Источники цитирований">
        <Suspense fallback={<p role="status">Загружаем источники цитирований…</p>}>
          <CitationSources projectId={projectId} workspaceId={user.workspaceId} />
        </Suspense>
      </Section>

      <Section id="competitors" title="Конкуренты">
        {competitors.length === 0 ? (
          <EmptyState>Конкуренты не добавлены.</EmptyState>
        ) : (
          <ul className="divide-y divide-border">
            {competitors.map((competitor) => (
              <li key={competitor.domain} className="flex items-center justify-between py-2">
                <span className="text-sm text-foreground/90">{competitor.domain}</span>
                <span className="text-xs text-muted-foreground">
                  {competitor.name ?? "—"}
                  {competitor.siteType ? ` · ${competitor.siteType}` : ""}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section
        id="results" title="Результаты"
        subtitle={`${runs.length} последних запусков и ${reports.length} отчётов. Все файлы и история — в одном разделе.`}
      >
        <Link
          href={`/projects/${projectId}/results` as Route}
          className="inline-block rounded-md border border-success/30 px-3 py-1.5 text-sm text-success hover:bg-success/10"
        >
          Открыть запуски и отчёты →
        </Link>
      </Section>
    </>
  );
}

async function CitationSources({ projectId, workspaceId }: { projectId: string; workspaceId: string }) {
  const neuroSources = await withWorkspace(workspaceId, async () => {
    const db = getDb();
    const checks = await listAiChecks(db, { projectId, statuses: ["ok"], limit: 1000 });
    return aggregateNeuroSources(checks, await getProjectDomain(db, projectId) ?? "");
  });
  return (
      <>
        <p className="mb-3 text-xs text-muted-foreground">
          Успешных проверок: {neuroSources.checksTotal}. Из них со ссылкой на наш сайт: {neuroSources.ourChecks}.
        </p>
        {neuroSources.checksTotal === 0 ? (
          <EmptyState>Пока нет успешных нейро-проверок — источники появятся после neuro_check.</EmptyState>
        ) : (
          <div className="grid gap-6 lg:grid-cols-3">
            <div>
              <h3 className="mb-2 text-sm font-medium text-foreground/80">Топ доменов-источников</h3>
              <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs text-muted-foreground">
                    <th className="py-1 pr-2">Домен</th>
                    <th className="py-1 pr-2">Тип</th>
                    <th className="py-1 pr-2">Цит.</th>
                    <th className="py-1">Проверок</th>
                  </tr>
                </thead>
                <tbody>
                  {neuroSources.domains.slice(0, 20).map((d) => (
                    <tr key={d.domain} className="border-b border-border">
                      <td className="py-1.5 pr-2 text-foreground/90">{d.domain}</td>
                      <td className="py-1.5 pr-2 text-xs text-muted-foreground">{NEURO_SOURCE_TYPE_LABELS[d.type] ?? d.type}</td>
                      <td className="py-1.5 pr-2">{d.citations}</td>
                      <td className="py-1.5 text-muted-foreground">{d.checks}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
            </div>
            <div>
              <h3 className="mb-2 text-sm font-medium text-foreground/80">Нас цитируют</h3>
              {neuroSources.ourCitations.length === 0 ? (
                <EmptyState>Наш домен пока не встречается в источниках.</EmptyState>
              ) : (
                <ul className="max-h-72 space-y-1 overflow-y-auto text-sm">
                  {neuroSources.ourCitations.slice(0, 20).map((c, i) => (
                    <li key={`${c.url}-${i}`} className="border-b border-border py-1.5">
                      <a
                        href={c.url}
                        target="_blank"
                        rel="noreferrer"
                        className="text-success hover:underline"
                      >
                        {c.domain}
                      </a>
                      <span className="ml-2 text-xs text-muted-foreground">
                        {c.engine}
                        {c.position !== null ? ` · поз. ${c.position}` : ""} ·{" "}
                        {c.checkedAt.toISOString().slice(0, 10)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div>
              <h3 className="mb-2 text-sm font-medium text-foreground/80">Пробелы — кого цитируют без нас</h3>
              {neuroSources.gapDomains.length === 0 ? (
                <EmptyState>Пробелов не найдено.</EmptyState>
              ) : (
                <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-xs text-muted-foreground">
                      <th className="py-1 pr-2">Домен</th>
                      <th className="py-1 pr-2">Тип</th>
                      <th className="py-1 pr-2">Без нас</th>
                      <th className="py-1">Всего</th>
                    </tr>
                  </thead>
                  <tbody>
                    {neuroSources.gapDomains.slice(0, 20).map((d) => (
                      <tr key={d.domain} className="border-b border-border">
                        <td className="py-1.5 pr-2 text-foreground/90">{d.domain}</td>
                        <td className="py-1.5 pr-2 text-xs text-muted-foreground">{NEURO_SOURCE_TYPE_LABELS[d.type] ?? d.type}</td>
                        <td className="py-1.5 pr-2 text-warning">{d.gapCitations}</td>
                        <td className="py-1.5 text-muted-foreground">{d.totalCitations}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                </div>
              )}
            </div>
          </div>
        )}
      </>
  );
}
