import Link from "next/link";
import type { Route } from "next";
import { ListChecks, Plus, ScanLine } from "lucide-react";
import { hasAnyUser, listAccessibleProjects, listProjectRuns, listTodoTasks } from "@seo/db";
import { getDb, withSystem, withWorkspace } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import AppShell from "@/components/app-shell";
import ProjectForm from "@/components/project-form";
import { buildHomeDashboard, type HomeAction } from "@/lib/home-dashboard";
import { runToolLabel } from "@/lib/tool-titles";
import { formatMskDateTime } from "@/lib/datetime";
import { StatusBadge } from "@/components/status-badge";
import { buttonClass } from "@/components/ui/button";
import { Card } from "@/components/ui/card";

export const dynamic = "force-dynamic";

/** Главная: bootstrap-статус + сводка по проектам (для авторизованных). */
export default async function HomePage() {
  const needsSetup = !(await withSystem(() => hasAnyUser(getDb())));

  if (needsSetup) {
    return (
      <div className="min-h-screen bg-muted">
        <main className="mx-auto max-w-3xl px-6 py-12">
          <div className="rounded-2xl border border-warning/30 bg-warning/10 p-6">
            <h1 className="text-2xl font-semibold tracking-tight text-warning">
              Первый запуск: создайте администратора
            </h1>
            <p className="mt-2 text-sm text-warning">
              Система ещё не настроена. Регистрация закрыта — создайте admin по
              одноразовому SETUP_CODE.
            </p>
            <Link
              href="/setup"
              className="mt-4 inline-block rounded-md bg-amber-600 px-4 py-2 text-sm text-white hover:bg-warning"
            >
              Настроить
            </Link>
          </div>
        </main>
      </div>
    );
  }

  const user = await getCurrentUser();
  const projects = user
    ? await withWorkspace(user.workspaceId, () =>
        listAccessibleProjects(getDb(), {
          userId: user.id,
          workspaceId: user.workspaceId,
          role: user.role,
        }),
      )
    : [];
  const runsByProject: Record<string, Awaited<ReturnType<typeof listProjectRuns>>> = {};
  const actionsByProject: Record<string, HomeAction[]> = {};
  if (user) {
    await withWorkspace(user.workspaceId, async () => {
      const db = getDb();
      for (const project of projects) {
        runsByProject[project.id] = await listProjectRuns(db, project.id, 10);
        actionsByProject[project.id] = (await listTodoTasks(db, project.id)).map((action) => ({
          id: action.id,
          title: action.titleRu,
          priority: action.priority,
          status: action.status,
          dueDate: action.dueDate,
        }));
      }
    });
  }
  const dashboard = buildHomeDashboard({ projects, runs: runsByProject, actions: actionsByProject });
  const openActions = dashboard.reduce((total, row) => total + row.openActions, 0);
  const failedRuns = dashboard.reduce((total, row) => total + row.failedRuns, 0);
  const attention = dashboard.filter((row) => row.attention > 0);
  const recentRuns = projects.flatMap((project) =>
    (runsByProject[project.id] ?? []).map((run) => ({ project, run })),
  ).sort((left, right) => right.run.createdAt.getTime() - left.run.createdAt.getTime()).slice(0, 5);
  const sectionLink = "inline-flex min-h-11 items-center rounded-sm text-sm font-medium text-success hover:underline";

  return (
    <AppShell>
      <h1 className="text-2xl font-semibold tracking-tight text-foreground">Обзор проектов</h1>
      {user ? (
        <>
          <nav aria-label="Быстрые действия" className="mt-4 flex flex-wrap gap-2">
            <Link href="/projects/new" className={buttonClass("primary", "md", "min-h-11")}>
              <Plus className="size-4" aria-hidden="true" /> Создать проект
            </Link>
            <Link href="/scenarios/quick_audit" className={buttonClass("secondary", "md", "min-h-11")}>
              <ScanLine className="size-4" aria-hidden="true" /> Быстрый аудит
            </Link>
            <Link href="/scenarios/semantics" className={buttonClass("secondary", "md", "min-h-11")}>
              <ListChecks className="size-4" aria-hidden="true" /> Собрать семантику
            </Link>
          </nav>
          <dl className="mt-6 grid overflow-hidden rounded-lg border border-border bg-card sm:grid-cols-3 sm:divide-x sm:divide-border">
            <div className="p-4">
              <dt className="text-xs text-muted-foreground">Доступные проекты</dt>
              <dd className="mt-1 text-2xl font-semibold tabular-nums">{projects.length}</dd>
            </div>
            <div className="border-t border-border p-4 sm:border-t-0">
              <dt className="text-xs text-muted-foreground">Открытые исправления</dt>
              <dd className="mt-1 text-2xl font-semibold tabular-nums">{openActions}</dd>
            </div>
            <div className="border-t border-border p-4 sm:border-t-0">
              <dt className="text-xs text-muted-foreground">Ошибки запусков</dt>
              <dd className={`mt-1 text-2xl font-semibold tabular-nums ${failedRuns > 0 ? "text-danger" : ""}`}>{failedRuns}</dd>
              <dd className="mt-1 text-xs text-muted-foreground">Среди последних 10 запусков каждого проекта</dd>
            </div>
          </dl>
          {projects.length === 0 ? (
            <Card className="mt-6 rounded-lg border border-border bg-card p-6">
              <p className="text-sm text-muted-foreground">Добавьте первый сайт: домен и параметры проверки.</p>
              <div className="mt-4 max-w-xl"><ProjectForm /></div>
            </Card>
          ) : null}
          <div className="mt-6 grid gap-6 xl:grid-cols-2">
            {projects.length > 0 && (
              <section aria-labelledby="home-attention" className="min-w-0">
                <div className="flex flex-wrap items-center justify-between gap-x-3 border-b border-border">
                  <h2 id="home-attention" className="py-2 text-lg font-semibold">Требует внимания</h2>
                  <Link href="/projects" className={sectionLink}>Все проекты →</Link>
                </div>
                {attention.length === 0 ? (
                  <p className="py-4 text-sm text-muted-foreground">Нет открытых исправлений и ошибок в недавних запусках.</p>
                ) : (
                  <ul className="divide-y divide-border">
                    {attention.map((row) => (
                      <li key={row.project.id} className="py-2 wrap-anywhere">
                        <Link href={`/projects/${row.project.id}` as Route} className={sectionLink}>{row.project.name}</Link>
                        <p className="text-sm text-muted-foreground">{row.project.domain}</p>
                        <p className="mt-2 flex flex-wrap gap-x-4 text-sm">
                          {row.failedRuns > 0 && <span className="text-danger">Ошибки запусков: {row.failedRuns}</span>}
                          {row.openActions > 0 && <span>Открытые исправления: {row.openActions}</span>}
                        </p>
                        {row.nextAction && (
                          <Link href={`/projects/${row.project.id}/actions` as Route} className={sectionLink}>
                            Следующее исправление: {row.nextAction.title}
                          </Link>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )}
            <section aria-labelledby="home-recent-runs" className="min-w-0">
              <div className="flex flex-wrap items-center justify-between gap-x-3 border-b border-border">
                <h2 id="home-recent-runs" className="py-2 text-lg font-semibold">Последние запуски</h2>
                <Link href="/runs" className={sectionLink}>Вся история →</Link>
              </div>
              {recentRuns.length === 0 ? (
                <p className="py-4 text-sm text-muted-foreground">Запусков пока нет.</p>
              ) : (
                <ol className="divide-y divide-border">
                  {recentRuns.map(({ project, run }) => (
                    <li key={run.id} className="py-2">
                      <Link href={`/runs/${run.id}` as Route} className="flex min-h-11 flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-sm py-2 text-sm hover:bg-card">
                        <span className="min-w-0 wrap-anywhere">
                          <span className="block font-medium text-success underline underline-offset-2">{runToolLabel(run.toolId) ?? "Запуск"}</span>
                          <span className="block text-muted-foreground">{project.name}</span>
                        </span>
                        <span className="flex flex-wrap items-center gap-2">
                          <StatusBadge status={run.status} />
                          <time dateTime={run.createdAt.toISOString()} className="text-xs text-muted-foreground tabular-nums">
                            {formatMskDateTime(run.createdAt)} МСК
                          </time>
                        </span>
                      </Link>
                    </li>
                  ))}
                </ol>
              )}
            </section>
          </div>
        </>
      ) : (
        <Card className="mt-8 rounded-lg border border-border bg-card p-6">
          <p className="text-sm text-muted-foreground">
            Войдите, чтобы увидеть проекты и инструменты.
          </p>
          <Link
            href="/login"
            className="mt-3 inline-block rounded-md bg-foreground px-4 py-2 text-sm font-medium text-background hover:opacity-90"
          >
            Войти
          </Link>
        </Card>
      )}
    </AppShell>
  );
}
