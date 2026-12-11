"use client";

import Link from "next/link";
import type { Route } from "next";
import { usePathname } from "next/navigation";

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

function isActive(pathname: string, href: string): boolean {
  return href === "/admin" ? pathname === "/admin" : pathname.startsWith(href);
}

/**
 * Навигация админки: активный раздел по pathname. На узких экранах —
 * горизонтальная прокрутка, с md — вертикальный список групп.
 */
export default function AdminNav() {
  const pathname = usePathname();

  return (
    <nav
      aria-label="Разделы админки"
      className="flex shrink-0 gap-1 overflow-x-auto pb-2 md:w-48 md:flex-col md:gap-5 md:overflow-visible md:pb-0"
    >
      {ADMIN_TABS.map((group) => (
        <div key={group.title} className="flex shrink-0 gap-1 md:block md:shrink">
          <div className="hidden px-3 pb-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground md:block">
            {group.title}
          </div>
          <div className="flex gap-1 md:flex-col md:gap-0.5">
            {group.items.map((tab) => (
              <Link
                key={tab.href}
                href={tab.href as Route}
                aria-current={isActive(pathname, tab.href) ? "page" : undefined}
                className={
                  isActive(pathname, tab.href)
                    ? "block whitespace-nowrap rounded-md bg-success/10 px-3 py-1.5 text-sm font-medium text-success"
                    : "block whitespace-nowrap rounded-md px-3 py-1.5 text-sm text-foreground/80 hover:bg-muted"
                }
              >
                {tab.label}
              </Link>
            ))}
          </div>
        </div>
      ))}
    </nav>
  );
}
