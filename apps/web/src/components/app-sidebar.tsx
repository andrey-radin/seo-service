"use client";

import Link from "next/link";
import type { Route } from "next";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { ChevronDown, Menu, X } from "lucide-react";

/**
 * Левая навигация в стиле двухколоночного shell (§ UI): группы инструментов,
 * переключатель проекта сверху, активный пункт по pathname. Клиентский
 * компонент — нужен usePathname и раскрытие групп.
 *
 * Спека design-pass: на <md сайдбар — выдвижная панель поверх контента
 * (бургер в левом верхнем углу, backdrop, закрытие по ссылке/фону).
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

function NavLink({
  item,
  active,
  onNavigate,
}: {
  item: NavItem;
  active: boolean;
  onNavigate?: () => void;
}) {
  return (
    <Link
      href={item.href as Route}
      onClick={onNavigate}
      aria-current={active ? "page" : undefined}
      className={
        active
          ? "block rounded-md bg-success/10 px-3 py-2 text-sm font-medium text-success"
          : "block rounded-md px-3 py-2 text-sm text-muted-foreground hover:bg-muted hover:text-foreground"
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
  const [mobileOpen, setMobileOpen] = useState(false);

  // Переход по ссылке внутри панели закрывает её (мобильный сценарий).
  useEffect(() => {
    setMobileOpen(false);
  }, [pathname]);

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
  const closeMobile = () => setMobileOpen(false);

  return (
    <>
      <button
        type="button"
        aria-label={mobileOpen ? "Закрыть меню" : "Открыть меню"}
        aria-expanded={mobileOpen}
        onClick={() => setMobileOpen((open) => !open)}
        className="fixed left-3 top-3 z-40 flex h-10 w-10 items-center justify-center rounded-lg border border-border bg-card text-foreground/80 shadow-sm md:hidden"
      >
        {mobileOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
      </button>

      {mobileOpen && (
        <div
          className="fixed inset-0 z-40 bg-background/30 md:hidden"
          onClick={closeMobile}
          aria-hidden="true"
        />
      )}

      <aside
        className={`fixed inset-y-0 left-0 z-50 flex w-72 flex-col border-r border-border bg-card transition-transform duration-200 md:static md:z-auto md:w-60 md:translate-x-0 ${
          mobileOpen ? "translate-x-0" : "-translate-x-full"
        }`}
      >
        <div className="flex items-start justify-between border-b border-border px-4 py-3">
          <div>
            <Link href="/" className="font-semibold text-foreground" onClick={closeMobile}>
              SEO-центр
            </Link>
            <div className="mt-2 text-xs text-muted-foreground">{user.name}</div>
          </div>
          <button
            type="button"
            aria-label="Закрыть меню"
            onClick={closeMobile}
            className="rounded-md p-1 text-muted-foreground hover:bg-muted md:hidden"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="border-b border-border px-4 py-3">
          <button
            type="button"
            onClick={() => setProjectsOpen((open) => !open)}
            aria-expanded={projectsOpen}
            className="flex w-full items-center justify-between rounded-lg border border-border px-3 py-2 text-left text-sm hover:bg-muted"
          >
            <span className="min-w-0">
              <span className="block truncate font-medium text-foreground/90">
                {activeProject ? activeProject.name : "Проекты"}
              </span>
              <span className="block truncate text-xs text-muted-foreground">
                {activeProject ? activeProject.domain : `${projects.length} шт.`}
              </span>
            </span>
            <ChevronDown
              className={`h-4 w-4 shrink-0 text-muted-foreground transition-transform ${projectsOpen ? "rotate-180" : ""}`}
            />
          </button>
          {projectsOpen && (
            <div className="mt-2 max-h-60 space-y-1 overflow-y-auto">
              {projects.length === 0 && (
                <p className="px-3 py-1 text-xs text-muted-foreground">Проектов нет</p>
              )}
              {projects.map((project) => (
                <Link
                  key={project.id}
                  href={`/projects/${project.id}` as Route}
                  onClick={() => {
                    setProjectsOpen(false);
                    closeMobile();
                  }}
                  className={
                    activeProject?.id === project.id
                      ? "block truncate rounded-md bg-success/10 px-3 py-1.5 text-sm text-success"
                      : "block truncate rounded-md px-3 py-1.5 text-sm text-muted-foreground hover:bg-muted"
                  }
                >
                  {project.name}
                </Link>
              ))}
              <Link
                href="/projects"
                onClick={() => {
                  setProjectsOpen(false);
                  closeMobile();
                }}
                className="block rounded-md px-3 py-1.5 text-xs text-muted-foreground hover:bg-muted"
              >
                Все проекты…
              </Link>
            </div>
          )}
        </div>

        <nav className="flex-1 space-y-5 overflow-y-auto px-3 py-4">
          {groups.map((group) => (
            <div key={group.title} className="mt-2">
              <div className="px-3 pb-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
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
                    onNavigate={closeMobile}
                  />
                ))}
              </div>
            </div>
          ))}
        </nav>
      </aside>
    </>
  );
}
