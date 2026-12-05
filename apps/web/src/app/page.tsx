import Link from "next/link";
import type { Route } from "next";
import { hasAnyUser, listAccessibleProjects, listProjectRuns, listTodoTasks } from "@seo/db";
import { getDb, withSystem, withWorkspace } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import AppShell from "@/components/app-shell";
import ProjectForm from "@/components/project-form";
import { buildHomeDashboard, type HomeAction } from "@/lib/home-dashboard";
import { runToolLabel } from "@/lib/tool-titles";

export const dynamic = "force-dynamic";

/** Главная: bootstrap-статус + сводка по проектам (для авторизованных). */
export default async function HomePage() {
  const needsSetup = !(await withSystem(() => hasAnyUser(getDb())));

  if (needsSetup) {
    return (
      <div className="min-h-screen bg-zinc-50">
        <main className="mx-auto max-w-3xl px-6 py-12">
          <div className="rounded-2xl border border-amber-200 bg-amber-50 p-6">
            <h1 className="text-xl font-semibold text-amber-900">
              Первый запуск: создайте администратора
            </h1>
            <p className="mt-2 text-sm text-amber-800">
              Система ещё не настроена. Регистрация закрыта — создайте admin по
              одноразовому SETUP_CODE.
            </p>
            <Link
              href="/setup"
              className="mt-4 inline-block rounded-md bg-amber-600 px-4 py-2 text-sm text-white hover:bg-amber-500"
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
      <h1 className="text-xl font-semibold text-zinc-900">Обзор проектов</h1>
      <p className="mt-2 text-sm text-zinc-600">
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
              <div key={String(label)} className="rounded-lg border border-zinc-200 bg-white p-4">
                <div className="text-xs text-zinc-500">{label}</div>
                <div className="mt-1 text-2xl font-semibold text-zinc-900">{value}</div>
              </div>
            ))}
          </div>
          {projects.length === 0 ? (
            <div className="mt-6 rounded-lg border border-zinc-200 bg-white p-6">
              <p className="text-sm text-zinc-500">Добавьте первый сайт: домен и параметры проверки.</p>
              <div className="mt-4 max-w-xl"><ProjectForm /></div>
            </div>
          ) : (
            <section className="mt-8">
              <div className="flex items-center justify-between gap-3">
                <h2 className="text-base font-semibold text-zinc-500">Требует внимания</h2>
                <Link href="/projects" className="text-sm text-emerald-700 hover:underline">Все проекты →</Link>
              </div>
              <div className="mt-3 space-y-3">
                {dashboard.map((row) => (
                  <div key={row.project.id} className="rounded-lg border border-zinc-200 bg-white p-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <Link href={`/projects/${row.project.id}` as Route} className="font-medium text-zinc-900 hover:text-emerald-700">{row.project.name}</Link>
                        <div className="mt-1 text-sm text-zinc-500">{row.project.domain}</div>
                      </div>
                      <span className={`rounded-full px-2 py-0.5 text-xs ${row.attention > 0 ? "bg-amber-100 text-amber-800" : "bg-emerald-100 text-emerald-800"}`}>
                        {row.attention > 0 ? `Задач: ${row.attention}` : "Без критичных задач"}
                      </span>
                    </div>
                    <div className="mt-3 grid gap-2 text-sm text-zinc-600 sm:grid-cols-2">
                      <div>
                        <span className="text-xs text-zinc-400">Следующее исправление</span>
                        <div>{row.nextAction?.title ?? "Нет открытых исправлений"}</div>
                      </div>
                      <div>
                        <span className="text-xs text-zinc-400">Последний запуск</span>
                        <div>{row.latestRun ? `${runToolLabel(row.latestRun.toolId) ?? row.latestRun.status} · ${row.latestRun.status}` : "Запусков не было"}</div>
                      </div>
                    </div>
                    <div className="mt-3 flex gap-3">
                      <Link href={`/projects/${row.project.id}` as Route} className="text-sm text-emerald-700 hover:underline">Открыть проект →</Link>
                      <Link href={`/projects/${row.project.id}/actions` as Route} className="text-sm text-zinc-600 hover:underline">План работ →</Link>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}
          <section className="mt-8 rounded-lg border border-zinc-200 bg-white p-4">
            <h2 className="text-base font-medium text-zinc-500">Быстрый старт</h2>
            <div className="mt-3 flex flex-wrap gap-3 text-sm">
              <Link href="/scenarios/quick_audit" className="text-emerald-700 hover:underline">Провести быстрый аудит</Link>
              <Link href="/scenarios/semantics" className="text-emerald-700 hover:underline">Собрать семантику</Link>
              <Link href="/scenarios" className="text-emerald-700 hover:underline">Выбрать сценарий</Link>
            </div>
          </section>
        </>
      ) : (
        <div className="mt-8 rounded-lg border border-zinc-200 bg-white p-6">
          <p className="text-sm text-zinc-600">
            Войдите, чтобы увидеть проекты и инструменты.
          </p>
          <Link
            href="/login"
            className="mt-3 inline-block rounded-md bg-zinc-900 px-4 py-2 text-sm text-white hover:bg-zinc-700"
          >
            Войти
          </Link>
        </div>
      )}
    </AppShell>
  );
}
