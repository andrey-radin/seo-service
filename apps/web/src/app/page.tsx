import Link from "next/link";
import type { Route } from "next";
import { hasAnyUser, listAccessibleProjects, listProjectRuns, listTodoTasks } from "@seo/db";
import { getDb, withSystem, withWorkspace } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import AppShell from "@/components/app-shell";
import ProjectForm from "@/components/project-form";
import { buildHomeDashboard, type HomeAction } from "@/lib/home-dashboard";
import { runToolLabel } from "@/lib/tool-titles";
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

  return (
    <AppShell>
      <h1 className="text-2xl font-semibold tracking-tight text-foreground">Обзор проектов</h1>
      <p className="mt-2 text-sm text-muted-foreground">
        Что требует внимания: ошибки запусков, открытые исправления и следующий шаг по каждому сайту.
      </p>

      {user ? (
        <>
          <div className="mt-6 grid gap-3 sm:grid-cols-3">
            {[
              ["Проектов", projects.length],
              ["Открытых исправлений", openActions],
              ["Ошибок запусков", failedRuns],
            ].map(([label, value]) => (
              <Card key={String(label)} className="rounded-lg border border-border bg-card p-4">
                <div className="text-xs text-muted-foreground">{label}</div>
                <div className="mt-1 text-2xl font-semibold text-foreground">{value}</div>
              </Card>
            ))}
          </div>
          {projects.length === 0 ? (
            <Card className="mt-6 rounded-lg border border-border bg-card p-6">
              <p className="text-sm text-muted-foreground">Добавьте первый сайт: домен и параметры проверки.</p>
              <div className="mt-4 max-w-xl"><ProjectForm /></div>
            </Card>
          ) : (
            <section className="mt-8">
              <div className="flex items-center justify-between gap-3">
                <h2 className="text-base font-semibold text-muted-foreground">Требует внимания</h2>
                <Link href="/projects" className="text-sm text-success hover:underline">Все проекты →</Link>
              </div>
              <div className="mt-3 space-y-3">
                {dashboard.map((row) => (
                  <Card key={row.project.id} className="rounded-lg border border-border bg-card p-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <Link href={`/projects/${row.project.id}` as Route} className="font-medium text-foreground hover:text-success">{row.project.name}</Link>
                        <div className="mt-1 text-sm text-muted-foreground">{row.project.domain}</div>
                      </div>
                      <span className={`rounded-full px-2 py-0.5 text-xs ${row.attention > 0 ? "bg-warning/10 text-warning" : "bg-success/10 text-success"}`}>
                        {row.attention > 0 ? `Задач: ${row.attention}` : "Без критичных задач"}
                      </span>
                    </div>
                    <div className="mt-3 grid gap-2 text-sm text-muted-foreground sm:grid-cols-2">
                      <div>
                        <span className="text-xs text-muted-foreground">Следующее исправление</span>
                        <div>{row.nextAction?.title ?? "Нет открытых исправлений"}</div>
                      </div>
                      <div>
                        <span className="text-xs text-muted-foreground">Последний запуск</span>
                        <div>{row.latestRun ? `${runToolLabel(row.latestRun.toolId) ?? row.latestRun.status} · ${row.latestRun.status}` : "Запусков не было"}</div>
                      </div>
                    </div>
                    <div className="mt-3 flex gap-3">
                      <Link href={`/projects/${row.project.id}` as Route} className="text-sm text-success hover:underline">Открыть проект →</Link>
                      <Link href={`/projects/${row.project.id}/actions` as Route} className="text-sm text-muted-foreground hover:underline">План работ →</Link>
                    </div>
                  </Card>
                ))}
              </div>
            </section>
          )}
          <section className="mt-8 rounded-lg border border-border bg-card p-4">
            <h2 className="text-base font-medium text-muted-foreground">Быстрый старт</h2>
            <div className="mt-3 flex flex-wrap gap-3 text-sm">
              <Link href="/scenarios/quick_audit" className="text-success hover:underline">Провести быстрый аудит</Link>
              <Link href="/scenarios/semantics" className="text-success hover:underline">Собрать семантику</Link>
              <Link href="/scenarios" className="text-success hover:underline">Выбрать сценарий</Link>
            </div>
          </section>
        </>
      ) : (
        <Card className="mt-8 rounded-lg border border-border bg-card p-6">
          <p className="text-sm text-muted-foreground">
            Войдите, чтобы увидеть проекты и инструменты.
          </p>
          <Link
            href="/login"
            className="mt-3 inline-block rounded-md bg-emerald-600 px-4 py-2 text-sm text-white hover:bg-emerald-500"
          >
            Войти
          </Link>
        </Card>
      )}
    </AppShell>
  );
}
