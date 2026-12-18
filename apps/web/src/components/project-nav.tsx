"use client";

import Link from "next/link";
import type { Route } from "next";
import { usePathname } from "next/navigation";

const TABS = [
  { slug: "", label: "Обзор" },
  { slug: "actions", label: "План работ" },
  { slug: "content", label: "Контент" },
  { slug: "monitoring", label: "Мониторинг" },
  { slug: "recommendations", label: "Возможности роста" },
  { slug: "pipelines", label: "Свои сценарии" },
  { slug: "results", label: "Результаты" },
  { slug: "settings", label: "Настройки" },
] as const;

export default function ProjectNav({ projectId }: { projectId: string }) {
  const pathname = usePathname();
  const base = `/projects/${projectId}`;

  return (
    <nav className="mt-4 flex gap-1 overflow-x-auto border-b border-border" aria-label="Разделы проекта">
      {TABS.map((tab) => {
        const href = tab.slug ? `${base}/${tab.slug}` : base;
        const active = tab.slug
          ? pathname === href || pathname.startsWith(`${href}/`)
          : pathname === base;
        return (
          <Link
            key={tab.slug || "overview"}
            href={href as Route}
            aria-current={active ? "page" : undefined}
            className={
              active
                ? "whitespace-nowrap border-b-2 border-foreground px-3 py-2 text-sm font-medium text-foreground"
                : "whitespace-nowrap border-b-2 border-transparent px-3 py-2 text-sm text-muted-foreground hover:text-foreground"
            }
          >
            {tab.label}
          </Link>
        );
      })}
    </nav>
  );
}
