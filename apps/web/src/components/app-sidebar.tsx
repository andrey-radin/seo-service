"use client";

import Link from "next/link";
import type { Route } from "next";
import { usePathname } from "next/navigation";
import { useState } from "react";

/**
 * Левая навигация в стиле двухколоночного shell (§ UI): группы инструментов,
 * переключатель проекта сверху, активный пункт по pathname. Клиентский
 * компонент — нужен usePathname и раскрытие групп.
 */

export interface SidebarProject {
  id: string;
  name: string;
  domain: string;
}

export interface SidebarUser {
  id: string;
  name: string;
  role: "user" | "admin";
}

interface NavItem {
  href: string;
  label: string;
}

interface NavGroup {
  title: string;
  items: NavItem[];
}

function NavLink({ item, active }: { item: NavItem; active: boolean }) {
  return (
    <Link
      href={item.href as Route}
      className={
        active
          ? "block rounded-md bg-emerald-50 px-3 py-1.5 text-sm font-medium text-emerald-800"
          : "block rounded-md px-3 py-1.5 text-sm text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900"
      }
    >
      {item.label}
    </Link>
  );
}

export default function AppSidebar({
  user,
  projects,
}: {
  user: SidebarUser;
  projects: SidebarProject[];
}) {
  const pathname = usePathname();
  const [projectsOpen, setProjectsOpen] = useState(false);

  const groups: NavGroup[] = [
    {
      title: "Обзор",
      items: [
        { href: "/", label: "Главная" },
        { href: "/inbox", label: "Входящие" },
        { href: "/projects", label: "Проекты" },
        { href: "/system", label: "Как устроена система" },
      ],
    },
    {
      title: "SEO",
      items: [
        { href: "/tools", label: "Инструменты" },
        { href: "/scenarios", label: "Сценарии" },
        { href: "/runs", label: "Запуски" },
      ],
    },
    {
      title: "Прочее",
      items: [
        { href: "/notifications", label: "Уведомления" },
        { href: "/integrations", label: "API и MCP" },
        { href: "/settings", label: "Настройки" },
      ],
    },
  ];

  if (user.role === "admin") {
    groups.push({
      title: "Админ",
      items: [{ href: "/admin", label: "Админ-панель" }],
    });
  }

  const activeProject = projects.find((p) => pathname.includes(p.id));

  return (
    <aside className="flex w-60 shrink-0 flex-col border-r border-zinc-200 bg-white">
      <div className="border-b border-zinc-200 px-4 py-3">
        <Link href="/" className="font-semibold text-zinc-900">
          SEO-центр
        </Link>
        <div className="mt-2 text-xs text-zinc-500">{user.name}</div>
      </div>

      <div className="border-b border-zinc-200 px-4 py-3">
        <button
          type="button"
          onClick={() => setProjectsOpen((open) => !open)}
          className="flex w-full items-center justify-between rounded-md border border-zinc-200 px-3 py-2 text-left text-sm hover:bg-zinc-50"
        >
          <span className="min-w-0">
            <span className="block truncate font-medium text-zinc-800">
              {activeProject ? activeProject.name : "Проекты"}
            </span>
            <span className="block truncate text-xs text-zinc-500">
              {activeProject ? activeProject.domain : `${projects.length} шт.`}
            </span>
          </span>
          <span className="text-zinc-400">{projectsOpen ? "▲" : "▼"}</span>
        </button>
        {projectsOpen && (
          <div className="mt-2 max-h-60 space-y-1 overflow-y-auto">
            {projects.length === 0 && (
              <p className="px-3 py-1 text-xs text-zinc-500">Проектов нет</p>
            )}
            {projects.map((project) => (
              <Link
                key={project.id}
                href={`/projects/${project.id}` as Route}
                onClick={() => setProjectsOpen(false)}
                className={
                  activeProject?.id === project.id
                    ? "block truncate rounded-md bg-emerald-50 px-3 py-1.5 text-sm text-emerald-800"
                    : "block truncate rounded-md px-3 py-1.5 text-sm text-zinc-600 hover:bg-zinc-100"
                }
              >
                {project.name}
              </Link>
            ))}
            <Link
              href="/projects"
              onClick={() => setProjectsOpen(false)}
              className="block rounded-md px-3 py-1.5 text-xs text-zinc-500 hover:bg-zinc-100"
            >
              Все проекты…
            </Link>
          </div>
        )}
      </div>

      <nav className="flex-1 space-y-5 overflow-y-auto px-3 py-4">
        {groups.map((group) => (
          <div key={group.title} className="mt-2">
            <div className="px-3 pb-1 text-[11px] font-semibold uppercase tracking-wide text-zinc-400">
              {group.title}
            </div>
            <div className="space-y-0.5">
              {group.items.map((item) => (
                <NavLink
                  key={item.href}
                  item={item}
                  active={
                    item.href === "/"
                      ? pathname === "/"
                      : pathname.startsWith(item.href)
                  }
                />
              ))}
            </div>
          </div>
        ))}
      </nav>
    </aside>
  );
}
