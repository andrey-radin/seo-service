import Link from "next/link";
import { redirect } from "next/navigation";
import type { Route } from "next";
import AppShell from "@/components/app-shell";
import { requireUser } from "@/lib/session";

export const dynamic = "force-dynamic";

/** Таб-навигация внутри Admin UI (§25), сгруппирована как в AutoSEO Admin. */
const ADMIN_TABS: { title: string; items: { href: string; label: string }[] }[] = [
  {
    title: "Instance",
    items: [
      { href: "/admin", label: "Обзор" },
      { href: "/admin/queue", label: "Очередь" },
      { href: "/admin/audit", label: "Журнал" },
    ],
  },
  {
    title: "People & Access",
    items: [{ href: "/admin/users", label: "Пользователи" }],
  },
  {
    title: "Configuration",
    items: [
      { href: "/admin/credits", label: "Кредиты" },
      { href: "/admin/integrations", label: "Интеграции" },
      { href: "/admin/llm", label: "LLM" },
      { href: "/admin/settings", label: "Настройки" },
    ],
  },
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
        <nav className="flex w-48 shrink-0 flex-col gap-5">
          {ADMIN_TABS.map((group) => (
            <div key={group.title}>
              <div className="px-3 pb-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                {group.title}
              </div>
              <div className="space-y-0.5">
                {group.items.map((tab) => (
                  <Link
                    key={tab.href}
                    href={tab.href as Route}
                    className="block rounded-md px-3 py-1.5 text-sm text-foreground/80 hover:bg-muted"
                  >
                    {tab.label}
                  </Link>
                ))}
              </div>
            </div>
          ))}
        </nav>
        <div className="min-w-0 flex-1">{children}</div>
      </div>
    </AppShell>
  );
}
