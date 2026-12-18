import Link from "next/link";
import { requireUser } from "@/lib/session";
import AppShell from "@/components/app-shell";
import ChangePasswordForm from "@/components/change-password-form";

export const dynamic = "force-dynamic";

/** Смена пароля текущего пользователя (better-auth, rate-limit в lib/auth.ts). */
export default async function ChangePasswordPage() {
  const user = await requireUser();

  return (
    <AppShell>
      <h1 className="text-2xl font-semibold tracking-tight text-foreground">Смена пароля</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        Учётная запись {user.email}. После смены пароля остальные сессии завершатся.
      </p>
      <section className="mt-6 rounded-lg border border-border bg-card p-4">
        <ChangePasswordForm />
      </section>
      <Link href="/settings" className="mt-4 inline-block text-sm text-muted-foreground hover:text-foreground">
        ← Назад в настройки
      </Link>
    </AppShell>
  );
}
