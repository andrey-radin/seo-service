import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/session";
import SetupForm from "@/components/setup-form";

export const dynamic = "force-dynamic";

/** Страница first-run setup: доступна только когда нет пользователей. */
export default async function SetupPage() {
  const user = await getCurrentUser();
  if (user) redirect("/");

  return (
    <main className="flex min-h-screen items-center justify-center bg-muted">
      <div className="w-full max-w-md rounded-2xl border border-border bg-card p-6 shadow-sm">
        <h1 className="text-2xl font-semibold tracking-tight text-foreground">Первый запуск</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Создайте администратора для доступа к платформе.
        </p>
        <div className="mt-6">
          <SetupForm />
        </div>
      </div>
    </main>
  );
}
