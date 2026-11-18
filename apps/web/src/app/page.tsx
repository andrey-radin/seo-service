import Link from "next/link";
import { hasAnyUser } from "@seo/db";
import { getDb } from "@/lib/db";
import AppHeader from "@/components/app-header";

export const dynamic = "force-dynamic";

/** Главная: готова ли к работе (bootstrap), ссылки на разделы. */
export default async function HomePage() {
  const needsSetup = !(await hasAnyUser(getDb()));

  return (
    <div className="min-h-screen bg-zinc-50">
      <AppHeader />
      <main className="mx-auto max-w-3xl px-6 py-12">
        {needsSetup ? (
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
        ) : (
          <section>
            <h1 className="text-2xl font-semibold text-zinc-900">
              Добро пожаловать в SEO-центр
            </h1>
            <p className="mt-2 text-zinc-600">
              Аудит, мониторинг и видимость сайтов по запросам.
            </p>
          </section>
        )}
      </main>
    </div>
  );
}
