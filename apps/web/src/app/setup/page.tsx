import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/session";
import SetupForm from "@/components/setup-form";

export const dynamic = "force-dynamic";

/** Страница first-run setup: доступна только когда нет пользователей. */
export default async function SetupPage() {
  const user = await getCurrentUser();
  if (user) redirect("/");

  return (
    <main className="flex min-h-screen items-center justify-center bg-zinc-50">
      <div className="w-full max-w-md rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm">
        <h1 className="text-xl font-semibold text-zinc-900">Первый запуск</h1>
        <p className="mt-1 text-sm text-zinc-600">
          Создайте администратора для доступа к платформе.
        </p>
        <div className="mt-6">
          <SetupForm />
        </div>
      </div>
    </main>
  );
}
