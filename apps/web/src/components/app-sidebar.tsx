"use client";

import Link from "next/link";
import type { Route } from "next";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  Bell,
  Blocks,
  ChevronsUpDown,
  FolderOpen,
  History,
  Inbox,
  Info,
  LayoutDashboard,
  LayoutGrid,
  ListTree,
  Menu,
  Settings,
  Shield,
  Wrench,
  X,
  type LucideIcon,
} from "lucide-react";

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
  icon: LucideIcon;
}

/** Плитка проекта из инициалов имени — аналог favicon в сайдбаре Seometry. */
function projectInitials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0]?.toUpperCase() ?? "")
    .join("") || "?";
}

interface NavGroup {
  title: string;
  items: NavItem[];
}

function isActivePath(pathname: string, href: string): boolean {
  return href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`);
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
  const Icon = item.icon;
  return (
    <Link
      href={item.href as Route}
      onClick={onNavigate}
      aria-current={active ? "page" : undefined}
      className={
        active
          ? "flex items-center gap-2.5 rounded-md bg-muted px-2.5 py-2 text-sm font-medium text-foreground"
          : "flex items-center gap-2.5 rounded-md px-2.5 py-2 text-sm text-muted-foreground hover:bg-muted hover:text-foreground"
      }
    >
      <Icon className="size-4 shrink-0" aria-hidden="true" />
      <span className="min-w-0 truncate">{item.label}</span>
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
  const mobileTriggerRef = useRef<HTMLButtonElement>(null);
  const mobileCloseRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);

  const closeMobile = () => {
    if (!mobileOpen) return;
    dialogRef.current?.close();
    setMobileOpen(false);
    mobileTriggerRef.current?.focus();
  };

  // Переход по ссылке внутри панели закрывает её (мобильный сценарий).
  useEffect(() => {
    setMobileOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!mobileOpen) return;
    dialogRef.current?.showModal();
    mobileCloseRef.current?.focus();
    const desktop = window.matchMedia("(min-width: 48rem)");
    const reset = () => setMobileOpen(false);
    desktop.addEventListener("change", reset);
    return () => desktop.removeEventListener("change", reset);
  }, [mobileOpen]);

  const groups: NavGroup[] = [
    {
      title: "Обзор",
      items: [
        { href: "/", label: "Главная", icon: LayoutDashboard },
        { href: "/inbox", label: "Входящие", icon: Inbox },
        { href: "/projects", label: "Проекты", icon: FolderOpen },
      ],
    },
    {
      title: "Инструменты и анализ",
      items: [
        { href: "/tools", label: "Инструменты", icon: Wrench },
        { href: "/scenarios", label: "Сценарии", icon: ListTree },
        { href: "/runs", label: "Запуски", icon: History },
      ],
    },
    {
      title: "Система",
      items: [
        { href: "/notifications", label: "Уведомления", icon: Bell },
        { href: "/integrations", label: "API и MCP", icon: Blocks },
        { href: "/settings", label: "Настройки", icon: Settings },
        { href: "/system", label: "Как устроена система", icon: Info },
      ],
    },
  ];

  if (user.role === "admin") {
    groups.push({
      title: "Администрирование",
      items: [{ href: "/admin", label: "Админ-панель", icon: Shield }],
    });
  }

  const activeProject = projects.find((p) => isActivePath(pathname, `/projects/${p.id}`));
  const panel = (
      <aside
        id="app-sidebar-navigation"
        className={`shrink-0 flex-col overflow-y-auto border-r border-border bg-sidebar md:flex md:w-64 ${
          mobileOpen ? "flex h-full" : "hidden"
        }`}
      >
        <div className="flex h-14 items-center gap-2 border-b border-border px-4">
          <Link href="/" className="flex min-w-0 items-center gap-2" onClick={closeMobile}>
            <span className="grid size-8 shrink-0 place-items-center overflow-hidden rounded-md" aria-hidden="true">
              <img src="/icon.svg" alt="" className="size-8" />
            </span>
            <span className="truncate text-sm font-semibold tracking-tight text-foreground">
              SEO-центр
            </span>
          </Link>
          <button
            ref={mobileCloseRef}
            type="button"
            aria-label="Закрыть меню"
            onClick={closeMobile}
            className="ml-auto flex size-11 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted md:hidden"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="px-2 py-2">
          <button
            id="project-switcher"
            type="button"
            aria-controls={projectsOpen ? "project-switcher-list" : undefined}
            onClick={() => setProjectsOpen((open) => !open)}
            aria-expanded={projectsOpen}
            aria-label={activeProject ? `${activeProject.name}, ${activeProject.domain}` : `Проекты: ${projects.length} шт.`}
            className="flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left hover:bg-muted"
          >
            {activeProject ? (
              <span
                className="grid size-6 shrink-0 place-items-center rounded-[4px] bg-foreground text-[10px] font-semibold text-background"
                aria-hidden="true"
              >
                {projectInitials(activeProject.name)}
              </span>
            ) : (
              <span
                className="grid size-6 shrink-0 place-items-center rounded-[4px] bg-muted text-muted-foreground"
                aria-hidden="true"
              >
                <LayoutGrid className="size-3.5" />
              </span>
            )}
            <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
              {activeProject ? activeProject.name : "Проекты"}
            </span>
            <ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          </button>
          {projectsOpen && (
            <div id="project-switcher-list" className="mt-1 max-h-60 space-y-0.5 overflow-y-auto px-2">
              {projects.length === 0 && (
                <p className="px-2 py-1 text-xs text-muted-foreground">Проектов нет</p>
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
                      ? "flex items-center gap-2.5 rounded-md bg-muted px-2 py-1.5 text-sm font-medium text-foreground"
                      : "flex items-center gap-2.5 rounded-md px-2 py-1.5 text-sm text-muted-foreground hover:bg-muted hover:text-foreground"
                  }
                >
                  <span
                    className="grid size-5 shrink-0 place-items-center rounded-[4px] bg-foreground text-[9px] font-semibold text-background"
                    aria-hidden="true"
                  >
                    {projectInitials(project.name)}
                  </span>
                  <span className="min-w-0 truncate">{project.name}</span>
                </Link>
              ))}
              <Link
                href="/projects"
                onClick={() => {
                  setProjectsOpen(false);
                  closeMobile();
                }}
                className="block rounded-md px-2 py-1.5 text-xs text-muted-foreground hover:bg-muted"
              >
                Все проекты…
              </Link>
            </div>
          )}
        </div>

        <nav aria-label="Основная навигация" className="space-y-5 px-2 py-2">
          {groups.map((group) => (
            <div key={group.title}>
              <div className="px-2.5 pb-1 text-xs font-medium text-muted-foreground">
                {group.title}
              </div>
              <div className="space-y-0.5">
                {group.items.map((item) => (
                  <NavLink
                    key={item.href}
                    item={item}
                    active={isActivePath(pathname, item.href)}
                    onNavigate={closeMobile}
                  />
                ))}
              </div>
            </div>
          ))}
        </nav>

        <div className="mt-auto border-t border-border px-4 py-3">
          <div className="truncate text-xs font-medium text-foreground">{user.name}</div>
          <div className="truncate text-[11px] text-muted-foreground">
            {user.role === "admin" ? "Администратор" : "Участник рабочей области"}
          </div>
        </div>
      </aside>
  );

  return (
    <>
      <button
        ref={mobileTriggerRef}
        id="app-menu-toggle"
        type="button"
        aria-controls="app-sidebar-navigation"
        aria-label="Открыть меню"
        aria-haspopup="dialog"
        aria-expanded={mobileOpen}
        onClick={() => setMobileOpen(true)}
        className="fixed left-3 top-2 z-40 flex size-11 items-center justify-center rounded-lg border border-border bg-card text-foreground md:hidden"
      >
        <Menu className="size-5" />
      </button>
      {mobileOpen ? (
        <dialog
          ref={dialogRef}
          aria-label="Меню приложения"
          onCancel={closeMobile}
          onClick={(event) => {
            if (event.target === event.currentTarget) closeMobile();
          }}
          className="m-0 h-dvh max-h-none w-72 max-w-full bg-sidebar p-0 text-foreground backdrop:bg-black/45"
        >
          {panel}
        </dialog>
      ) : panel}
    </>
  );
}
