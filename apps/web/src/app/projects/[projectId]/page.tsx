import Link from "next/link";
import { notFound } from "next/navigation";
import type { Route } from "next";
import {
  NotFoundError,
  assertProjectAccess,
  getLatestRunWithFindings,
  getLatestRunWithScores,
  listFindings,
  listNeuroEngineHealth,
  listNeuroMetricsDaily,
  listProjectClusters,
  listProjectCompetitors,
  listProjectKeywordSets,
  listProjectReports,
  listProjectRuns,
  listRunScores,
  listTodoTasks,
} from "@seo/db";
import { requireUser } from "@/lib/session";
import { getDb } from "@/lib/db";
import AppShell from "@/components/app-shell";
import FindingsPanel from "@/components/findings-panel";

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

/** Человекочитаемые названия шаблонов отчётов. */
const TEMPLATE_LABELS: Record<string, string> = {
  quick_audit: "Быстрый аудит",
  quick_audit_pages: "Быстрый аудит · страницы",
  quick_audit_findings: "Быстрый аудит · находки",
  full_diagnostics: "Полная диагностика",
  full_diagnostics_pages: "Полная диагностика · страницы",
  full_diagnostics_findings: "Полная диагностика · находки",
  full_diagnostics_workbook: "Полная диагностика · книга",
  seo_tags: "SEO-теги",
  seo_tags_csv: "SEO-теги · таблица",
  monitoring: "Мониторинг",
  monitoring_positions: "Мониторинг · позиции",
  neuro_monitoring_metrics: "Нейро-мониторинг · метрики",
  subdomains: "Поддомены",
  mirrors: "Зеркала",
  meta_tags: "Метатеги",
  copywriting_brief: "ТЗ на копирайтинг",
  seo_article: "SEO-статья",
  geo_materials: "GEO-материалы",
  topics: "Темы для статей",
};
const TODO_STATUS_LABELS: Record<string, string> = {
  open: "открыта",
  in_progress: "в работе",
  done: "выполнена",
  ignored: "игнорируется",
  resolved_auto: "закрыта автоматически",
};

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
    <section className="mt-6 rounded-lg border border-zinc-200 bg-white p-4">
      <h2 className="text-base font-medium text-zinc-500">{title}</h2>
      {subtitle && <p className="mt-1 text-xs text-zinc-400">{subtitle}</p>}
      <div className="mt-3">{children}</div>
    </section>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return <p className="text-sm text-zinc-500">{children}</p>;
}

/** Кольцо health-score в стиле AutoSEO: SVG circle с процентной обводкой. */
function HealthRing({ value, color }: { value: number; color: string }) {
  const radius = 52;
  const circumference = 2 * Math.PI * radius;
  const filled = (Math.max(0, Math.min(100, value)) / 100) * circumference;
  return (
    <svg viewBox="0 0 120 120" className="h-28 w-28 shrink-0">
      <circle cx="60" cy="60" r={radius} fill="none" stroke="#e4e4e7" strokeWidth="10" />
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
      <text x="60" y="58" textAnchor="middle" className="fill-zinc-900 text-2xl font-semibold">
        {value}
      </text>
      <text x="60" y="76" textAnchor="middle" className="fill-zinc-400 text-[9px]">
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
  text: "#14b8a6",
  optimization: "#84cc16",
};

function percent(value: number | null): string {
  if (value === null) return "н/д";
  return `${Math.round(value * 1000) / 10}%`;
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
    return <span className="text-xs text-zinc-400">нет данных</span>;
  }
  const parts = entries
    .filter((entry) => entry.value > 0)
    .map((entry) => `${entry.label}: ${entry.value}/${total}`);
  return (
    <div>
      <div className="flex h-2 w-full overflow-hidden rounded-full bg-zinc-100">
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
      <p className="mt-1 text-[11px] leading-tight text-zinc-500">{parts.join(" · ")}</p>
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

/** В UI показываем только имя файла: абсолютный путь — деталь сервера. */
function fileName(path: string | null): string {
  if (!path) return "файл не записан";
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] ?? path;
}

function isoDay(value: Date): string {
  return value.toISOString().slice(0, 10);
}

export default async function ProjectPage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;
  const user = await requireUser();
  const db = getDb();
  const actor = { userId: user.id, workspaceId: user.workspaceId, role: user.role };

  let project;
  try {
    project = await assertProjectAccess(db, actor, projectId);
  } catch (error) {
    if (error instanceof NotFoundError) notFound();
    throw error;
  }

  const [runs, keywordSets, clusters, todo, reports, competitors, neuro, neuroHealth] =
    await Promise.all([
    listProjectRuns(db, projectId, 20),
    listProjectKeywordSets(db, projectId),
    listProjectClusters(db, projectId, 10),
    listTodoTasks(db, projectId),
    listProjectReports(db, projectId, 20),
    listProjectCompetitors(db, projectId),
    listNeuroMetricsDaily(db, { projectId, limit: 200 }),
    listNeuroEngineHealth(db),
  ]);

  // Находки и оценки — из последних прогонов, где они реально есть: последним
  // завершённым прогоном может оказаться чат, и секции опустели бы при живых
  // данных. Смешивать прогоны нельзя, поэтому у каждой секции свой запуск.
  const [findingsRun, scoresRun] = await Promise.all([
    getLatestRunWithFindings(db, projectId),
    getLatestRunWithScores(db, projectId),
  ]);
  const [findings, latestScores] = await Promise.all([
    findingsRun ? listFindings(db, findingsRun.id) : Promise.resolve([]),
    scoresRun ? listRunScores(db, scoresRun.id) : Promise.resolve([]),
  ]);

  const findingsBySeverity = new Map<string, number>();
  for (const finding of findings) {
    findingsBySeverity.set(finding.severity, (findingsBySeverity.get(finding.severity) ?? 0) + 1);
  }
  const sortedFindings = [...findings].sort(
    (a, b) => SEVERITY_ORDER.indexOf(a.severity as never) - SEVERITY_ORDER.indexOf(b.severity as never),
  );

  // Нейро-метрики: строки идут по возрастанию даты, оставляем последнюю на движок.
  const latestNeuro = new Map<string, (typeof neuro)[number]>();
  for (const row of neuro) latestNeuro.set(row.engine, row);

  const keywordTotal = keywordSets.reduce((sum, set) => sum + set.keywordCount, 0);

  return (
    <AppShell>
      <Link href="/projects" className="text-sm text-zinc-500 hover:text-zinc-700">
        ← Проекты
      </Link>
      <h1 className="mt-2 text-xl font-semibold text-zinc-900">{project.name}</h1>
      <p className="mt-1 text-sm text-zinc-600">{project.domain}</p>
      <p className="mt-1 text-xs text-zinc-400">
        Регион: {project.settings.region?.join(", ") ?? "не задан"} · Устройство:{" "}
        {project.settings.deviceDefault ?? "desktop"} · Метод SERP:{" "}
        {project.settings.serpMethodDefault?.yandex ?? "auto"}
      </p>
      <div className="mt-3 flex flex-wrap gap-3 text-sm">
        <Link
          href={`/projects/${projectId}/chat` as Route}
          className="rounded-md border border-emerald-300 px-3 py-1.5 text-emerald-700 hover:bg-emerald-50"
        >
          Чат по проекту →
        </Link>
      </div>

      {/* Hero: health + KPI в одну полосу (стиль AutoSEO). */}
      {(() => {
        const seoScore = latestScores.find((s) => s.kind === "seo" && s.scope === "site");
        const anyScore = seoScore ?? latestScores[0];
        const health = anyScore ? Math.round(anyScore.value) : null;
        const critical = findingsBySeverity.get("critical") ?? 0;
        const warning = findingsBySeverity.get("warning") ?? 0;
        const info = findingsBySeverity.get("info") ?? 0;
        const ringColor = health === null ? "#a1a1aa" : health >= 80 ? "#10b981" : health >= 50 ? "#f59e0b" : "#ef4444";
        return (
          <div className="mt-4 rounded-xl border border-zinc-200 bg-white p-5">
            <div className="flex flex-wrap items-center gap-8">
              <HealthRing value={health ?? 0} color={ringColor} />
              <div className="grid flex-1 grid-cols-2 gap-x-8 gap-y-3 sm:grid-cols-4">
                <div>
                  <div className="text-xs text-zinc-500">Критичные</div>
                  <div className="text-xl font-semibold text-red-600">{critical}</div>
                </div>
                <div>
                  <div className="text-xs text-zinc-500">Предупреждения</div>
                  <div className="text-xl font-semibold text-amber-600">{warning}</div>
                </div>
                <div>
                  <div className="text-xs text-zinc-500">Инфо</div>
                  <div className="text-xl font-semibold text-zinc-700">{info}</div>
                </div>
                <div>
                  <div className="text-xs text-zinc-500">Фраз в семантике</div>
                  <div className="text-xl font-semibold text-zinc-800">{keywordTotal}</div>
                </div>
                <div>
                  <div className="text-xs text-zinc-500">TO DO открыто</div>
                  <div className="text-xl font-semibold text-zinc-800">{todo.length}</div>
                </div>
                <div>
                  <div className="text-xs text-zinc-500">Запусков (последние)</div>
                  <div className="text-xl font-semibold text-zinc-800">{runs.length}</div>
                </div>
                <div>
                  <div className="text-xs text-zinc-500">Конкурентов</div>
                  <div className="text-xl font-semibold text-zinc-800">{competitors.length}</div>
                </div>
                <div>
                  <div className="text-xs text-zinc-500">Отчётов</div>
                  <div className="text-xl font-semibold text-zinc-800">{reports.length}</div>
                </div>
              </div>
            </div>
            {/* Мини-полоса оценок по видам аудита */}
            {latestScores.length > 0 && (
              <div className="mt-5 border-t border-zinc-100 pt-4">
                <div className="flex flex-wrap gap-4">
                  {latestScores.slice(0, 8).map((score) => (
                    <div key={`${score.kind}:${score.scope}:${score.url ?? ""}`} className="min-w-24">
                      <div className="text-[11px] text-zinc-500">
                        {SCORE_LABELS[score.kind] ?? score.kind}
                      </div>
                      <div className="mt-1 flex items-center gap-2">
                        <div className="h-1.5 w-16 overflow-hidden rounded-full bg-zinc-100">
                          <div
                            className="h-full rounded-full"
                            style={{
                              width: `${Math.max(0, Math.min(100, score.value))}%`,
                              background: SCORE_COLORS[score.kind] ?? "#71717a",
                            }}
                          />
                        </div>
                        <span className="text-sm font-semibold text-zinc-800">{score.value}</span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        );
      })()}

      <Section
        title="Оценки"
        subtitle={
          scoresRun
            ? `Запуск ${scoresRun.toolId ?? scoresRun.kind} · ${isoDay(scoresRun.finishedAt ?? scoresRun.createdAt)}`
            : undefined
        }
      >
        {latestScores.length === 0 ? (
          <Empty>Оценок нет: нужен завершённый аудит проекта.</Empty>
        ) : (
          <div className="flex flex-wrap gap-3">
            {latestScores.map((score) => (
              <div
                key={`${score.kind}:${score.scope}:${score.url ?? ""}`}
                className="rounded-md border border-zinc-200 px-3 py-2"
              >
                <div className="text-xs text-zinc-500">
                  {SCORE_LABELS[score.kind] ?? score.kind}
                  {score.scope === "page" && score.url ? ` · ${score.url}` : ""}
                </div>
                <div className="text-lg font-semibold text-zinc-800">{score.value}</div>
              </div>
            ))}
          </div>
        )}
      </Section>

      <Section
        title="TO DO"
        subtitle={`Открытых задач: ${todo.length}. Сортировка по приоритету. Клик по задаче — список затронутых страниц.`}
      >
        {todo.length === 0 ? (
          <Empty>Открытых задач нет — либо аудит не проводился, либо всё закрыто.</Empty>
        ) : (
          <ul className="divide-y divide-zinc-100">
            {todo.slice(0, 20).map((task) => (
              <li key={task.id} className="py-2">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <div className="text-sm text-zinc-800">{task.titleRu}</div>
                    <div className="mt-1 text-xs text-zinc-400">
                      {task.ruleId ?? task.scope} · затронуто: {task.affected.length} ·{" "}
                      {TODO_STATUS_LABELS[task.status] ?? task.status}
                    </div>
                  </div>
                  <span className="shrink-0 rounded bg-zinc-100 px-2 py-0.5 text-xs text-zinc-600">
                    приоритет {task.priority}
                  </span>
                </div>
                {task.affected.length > 0 && (
                  <details className="mt-2">
                    <summary className="cursor-pointer text-xs font-medium text-emerald-700 hover:underline">
                      Список страниц ({task.affected.length})
                    </summary>
                    <ul className="mt-2 max-h-56 space-y-1 overflow-y-auto rounded-md border border-zinc-100 bg-zinc-50 p-3">
                      {task.affected.map((url, index) => (
                        <li key={index} className="break-all text-xs text-zinc-600">
                          {url.startsWith("http") ? (
                            <a
                              href={url}
                              target="_blank"
                              rel="noreferrer"
                              className="text-emerald-700 hover:underline"
                            >
                              {url}
                            </a>
                          ) : (
                            url
                          )}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section
        title="Находки"
        subtitle={
          findingsRun
            ? `Запуск ${findingsRun.id.slice(0, 8)} · ${isoDay(findingsRun.createdAt)}`
            : undefined
        }
      >
        {findings.length === 0 ? (
          <Empty>Находок нет: либо не было завершённого запуска, либо проверки ничего не нашли.</Empty>
        ) : (
          <FindingsPanel
            findings={sortedFindings.map((finding) => ({
              id: finding.id,
              ruleId: finding.ruleId,
              severity: finding.severity,
              url: finding.url ?? null,
            }))}
          />
        )}
      </Section>

      <Section
        title="Семантика"
        subtitle={`Наборов: ${keywordSets.length}, фраз: ${keywordTotal}.`}
      >
        {keywordSets.length === 0 ? (
          <Empty>Наборов фраз нет: запустите «Семантику» или импорт.</Empty>
        ) : (
          <ul className="divide-y divide-zinc-100">
            {keywordSets.map((set) => (
              <li key={set.id} className="flex items-center justify-between gap-4 py-2">
                <div>
                  <div className="text-sm text-zinc-800">{set.name}</div>
                  <div className="mt-1 text-xs text-zinc-400">
                    {set.source} · {isoDay(set.createdAt)}
                  </div>
                </div>
                <span className="shrink-0 text-xs text-zinc-600">
                  {phrases(set.keywordCount)}
                </span>
              </li>
            ))}
          </ul>
        )}
        {clusters.length > 0 && (
          <div className="mt-4">
            <h3 className="text-xs font-medium text-zinc-500">Кластеры</h3>
            <ul className="mt-2 divide-y divide-zinc-100">
              {clusters.map((cluster) => (
                <li key={cluster.id} className="flex items-center justify-between gap-4 py-2">
                  <div className="text-sm text-zinc-800">
                    {cluster.method} · {cluster.status}
                  </div>
                  <span className="text-xs text-zinc-600">
                    {phrases(cluster.itemCount)} · {isoDay(cluster.createdAt)}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </Section>

      <Section
        title="Нейро-метрики"
        subtitle="Последняя дата по каждому движку. Полоса — качество упоминаний (патч v3.8.1 §2)."
      >
        {latestNeuro.size === 0 ? (
          <Empty>
            Данных нет: нейро-мониторинг не запускался (или браузерный движок недоступен).
          </Empty>
        ) : (
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-zinc-200 text-zinc-500">
                <th className="py-2 pr-4">Движок</th>
                <th className="py-2 pr-4">Дата</th>
                <th className="py-2 pr-4">Промптов</th>
                <th className="py-2 pr-4">Упоминания</th>
                <th className="py-2 pr-4">Цитирования</th>
                <th className="py-2 pr-4">Качество упоминаний</th>
                <th className="py-2">SoV</th>
              </tr>
            </thead>
            <tbody>
              {[...latestNeuro.values()].map((row) => {
                const health = neuroHealth.find((entry) => entry.engine === row.engine);
                const coldStart =
                  row.baseSize > 0 && row.baseSize < COLD_START_MIN_CHECKS;
                return (
                  <tr key={row.engine} className="border-b border-zinc-100">
                    <td className="py-2 pr-4">
                      <span className="inline-flex items-center gap-2">
                        {row.engine}
                        {health !== undefined && health.status !== "ok" ? (
                          <span
                            title={
                              health.reason ??
                              `canary: drift ${health.driftPercent ?? "?"}% — требуется обновление селекторов парсера`
                            }
                            className="rounded bg-red-100 px-1.5 py-0.5 text-[10px] font-medium text-red-700"
                          >
                            на паузе
                          </span>
                        ) : null}
                        {coldStart ? (
                          <span
                            title={`Мало проверок (${row.baseSize} < ${COLD_START_MIN_CHECKS}): метрики не репрезентативны, фокус на on-site GEO readiness`}
                            className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-800"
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
                    <td className="py-2">{percent(row.sov)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </Section>

      <Section title="Конкуренты">
        {competitors.length === 0 ? (
          <Empty>Конкуренты не добавлены.</Empty>
        ) : (
          <ul className="divide-y divide-zinc-100">
            {competitors.map((competitor) => (
              <li key={competitor.domain} className="flex items-center justify-between py-2">
                <span className="text-sm text-zinc-800">{competitor.domain}</span>
                <span className="text-xs text-zinc-400">
                  {competitor.name ?? "—"}
                  {competitor.siteType ? ` · ${competitor.siteType}` : ""}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section
        title="Отчёты"
        subtitle="Клик по названию файла — скачивание."
      >
        {reports.length === 0 ? (
          <Empty>Отчётов нет.</Empty>
        ) : (
          <ul className="divide-y divide-zinc-100">
            {reports.map((report) => (
              <li key={report.id} className="flex items-start justify-between gap-4 py-2">
                <div>
                  <div className="text-sm text-zinc-800">
                    {TEMPLATE_LABELS[report.template] ?? report.template} · {report.format}
                  </div>
                  {report.path ? (
                    <a
                      href={`/api/reports/${report.id}/download`}
                      className="mt-1 inline-flex items-center gap-1 break-all text-xs text-emerald-700 hover:underline"
                      title="Скачать файл отчёта"
                    >
                      <span aria-hidden>⬇</span> {fileName(report.path)}
                    </a>
                  ) : (
                    <div className="mt-1 break-all text-xs text-zinc-400">
                      {fileName(report.path)}
                    </div>
                  )}
                </div>
                <span className="shrink-0 text-xs text-zinc-500">
                  {isoDay(report.createdAt)}
                  {report.evidenceComplete ? "" : " · evidence неполный"}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="История прогонов" subtitle="Последние 20 запусков проекта.">
        {runs.length === 0 ? (
          <Empty>Запусков ещё не было.</Empty>
        ) : (
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-zinc-200 text-zinc-500">
                <th className="py-2 pr-4">Дата</th>
                <th className="py-2 pr-4">Инструмент</th>
                <th className="py-2 pr-4">Тип</th>
                <th className="py-2 pr-4">Статус</th>
                <th className="py-2 pr-4">Кредиты</th>
                <th className="py-2">Деградации</th>
              </tr>
            </thead>
            <tbody>
              {runs.map((run) => (
                <tr key={run.id} className="border-b border-zinc-100">
                  <td className="py-2 pr-4">{isoDay(run.createdAt)}</td>
                  <td className="py-2 pr-4">{run.toolId ?? "—"}</td>
                  <td className="py-2 pr-4">{run.kind}</td>
                  <td className="py-2 pr-4">{run.status}</td>
                  <td className="py-2 pr-4">{run.creditsUsed}</td>
                  <td className="py-2 text-xs text-amber-700">
                    {run.degradations.length > 0 ? run.degradations.join(", ") : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Section>
    </AppShell>
  );
}
