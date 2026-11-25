import Link from "next/link";
import type { Route } from "next";
import { hasAnyUser, listAccessibleProjects } from "@seo/db";
import { getDb } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import AppShell from "@/components/app-shell";

export const dynamic = "force-dynamic";

/** Главная: bootstrap-статус + сводка по проектам (для авторизованных). */
export default async function HomePage() {
  const needsSetup = !(await hasAnyUser(getDb()));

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
    ? await listAccessibleProjects(getDb(), {
        userId: user.id,
        workspaceId: user.workspaceId,
        role: user.role,
      })
    : [];

  return (
    <AppShell>
      <h1 className="text-xl font-semibold text-zinc-900">
        Добро пожаловать в SEO-центр
      </h1>
      <p className="mt-2 text-sm text-zinc-600">
        Аудит, мониторинг и видимость сайтов по запросам.
      </p>

      {user ? (
        <>
          <h2 className="mt-8 text-base font-semibold text-zinc-500">Проекты</h2>
          {projects.length === 0 ? (
            <p className="mt-3 rounded-lg border border-zinc-200 bg-white p-6 text-sm text-zinc-500">
              Проектов пока нет. Проект создаётся вместе с первым аудитом или через Admin UI.
            </p>
          ) : (
            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {projects.slice(0, 6).map((project) => (
                <Link
                  key={project.id}
                  href={`/projects/${project.id}` as Route}
                  className="rounded-lg border border-zinc-200 bg-white p-4 hover:border-emerald-300 hover:bg-emerald-50/30"
                >
                  <div className="font-medium text-zinc-800">{project.name}</div>
                  <div className="mt-1 text-sm text-zinc-600">{project.domain}</div>
                </Link>
              ))}
            </div>
          )}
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
