import Link from "next/link";
import type { Route } from "next";
import { getCurrentUser } from "@/lib/session";

/** Хедер приложения: авторизация пользователя + ссылки. */
export default async function AppHeader() {
  const user = await getCurrentUser();

  return (
    <header className="flex items-center justify-between border-b border-zinc-200 px-6 py-3">
      <div className="flex items-center gap-6">
        <Link href="/" className="font-semibold text-zinc-900">
          SEO-центр
        </Link>
        {user && (
          <nav className="flex items-center gap-4 text-sm text-zinc-600">
            <Link href="/tools" className="hover:text-zinc-900">
              Инструменты
            </Link>
            <Link href="/projects" className="hover:text-zinc-900">
              Проекты
            </Link>
            <Link href="/runs" className="hover:text-zinc-900">
              Запуски
            </Link>
            <Link href="/notifications" className="hover:text-zinc-900">
              Уведомления
            </Link>
            <Link href="/settings" className="hover:text-zinc-900">
              Настройки
            </Link>
            {user.role === "admin" && (
              <Link href={"/admin/llm" as Route} className="hover:text-zinc-900">
                LLM
              </Link>
            )}
          </nav>
        )}
      </div>
      <div className="flex items-center gap-4 text-sm">
        {user ? (
          <>
            <span className="text-zinc-600">{user.name}</span>
            <form action="/api/auth/sign-out" method="post">
              <button
                type="submit"
                className="rounded-md border border-zinc-300 px-3 py-1 text-zinc-700 hover:bg-zinc-50"
              >
                Выйти
              </button>
            </form>
          </>
        ) : (
          <Link
            href="/login"
            className="rounded-md bg-zinc-900 px-3 py-1 text-white hover:bg-zinc-700"
          >
            Войти
          </Link>
        )}
      </div>
    </header>
  );
}
