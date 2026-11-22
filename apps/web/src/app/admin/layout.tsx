import Link from "next/link";
import { redirect } from "next/navigation";
import type { Route } from "next";
import AppShell from "@/components/app-shell";
import { requireUser } from "@/lib/session";

export const dynamic = "force-dynamic";

/** Таб-навигация внутри Admin UI (§25). Вкладки группируют домены админки. */
const ADMIN_TABS: { href: string; label: string }[] = [
  { href: "/admin", label: "Обзор" },
  { href: "/admin/users", label: "Пользователи" },
  { href: "/admin/credits", label: "Кредиты" },
  { href: "/admin/integrations", label: "Интеграции" },
  { href: "/admin/queue", label: "Очередь" },
  { href: "/admin/settings", label: "Настройки" },
  { href: "/admin/audit", label: "Журнал" },
  { href: "/admin/llm", label: "LLM" },
];

/**
 * §25: Admin UI. Все вложенные страницы доступны только администратору —
 * сам layout уже отклоняет не-админов, а API-маршруты дублируют проверку.
 */
export default async function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const user = await requireUser();
  if (user.role !== "admin") redirect("/");

  return (
    <AppShell>
      <div className="flex gap-6">
        <nav className="flex w-44 shrink-0 flex-col gap-1">
          {ADMIN_TABS.map((tab) => (
            <Link
              key={tab.href}
              href={tab.href as Route}
              className="rounded-md px-3 py-1.5 text-sm text-zinc-700 hover:bg-zinc-100"
            >
              {tab.label}
            </Link>
          ))}
        </nav>
        <div className="min-w-0 flex-1">{children}</div>
      </div>
    </AppShell>
  );
}
