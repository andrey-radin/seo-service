import Link from "next/link";
import type { Route } from "next";
import { listAccessibleProjects, listProjectSnapshots } from "@seo/db";
import { requireUser } from "@/lib/session";
import { getDb, withWorkspace } from "@/lib/db";
import { parseAuditSnapshot } from "@/lib/audit-snapshot";
import AppShell from "@/components/app-shell";
import ProjectForm from "@/components/project-form";
import { Card } from "@/components/ui/card";

export const dynamic = "force-dynamic";

/** Сколько последних снапшотов смотрим в поисках audit-снимка. */
const SNAPSHOT_SCAN = 10;

/** Тон health-точки по последнему audit-снимку проекта. */
type HealthTone = "danger" | "warning" | "success" | "muted";

const HEALTH_DOT: Record<HealthTone, string> = {
  danger: "bg-danger",
  warning: "bg-warning",
  success: "bg-success",
  muted: "bg-muted-foreground/40",
};

const HEALTH_TITLE: Record<HealthTone, string> = {
  danger: "Есть критичные находки",
  warning: "Есть предупреждения",
  success: "Критичных находок нет",
  muted: "Аудит ещё не запускался",
};

const HEALTH_BADGE: Record<HealthTone, string> = {
  danger: "bg-danger/10 text-danger",
  warning: "bg-warning/10 text-warning",
  success: "bg-success/10 text-success",
  muted: "bg-muted text-muted-foreground",
};

function projectCountLabel(count: number): string {
  const lastTwo = count % 100;
  const last = count % 10;
  const noun = lastTwo >= 11 && lastTwo <= 14
    ? "проектов"
    : last === 1
      ? "проект"
      : last >= 2 && last <= 4
        ? "проекта"
        : "проектов";
  return `${count} ${noun}`;
}

function healthOf(findings: readonly { severity: string }[]): HealthTone {
  if (findings.some((finding) => finding.severity === "critical")) return "danger";
  if (findings.some((finding) => finding.severity === "warning")) return "warning";
  return "success";
}

/** Список доступных проектов (UI-03): вход в карточку проекта. */
export default async function ProjectsPage() {
  const user = await requireUser();
  const actor = { userId: user.id, workspaceId: user.workspaceId, role: user.role };
  const { projects, health } = await withWorkspace(user.workspaceId, async () => {
    const db = getDb();
    const list = await listAccessibleProjects(db, actor);
    // Health-точка — из последнего audit-снимка; запросы последовательны
    // (одно соединение на scope). Снапшоты старше не важны: точка — «сейчас».
    const tones = new Map<string, HealthTone>();
    for (const project of list) {
      const snapshots = await listProjectSnapshots(db, actor, project.id, { limit: SNAPSHOT_SCAN });
      const audit = snapshots.find((entry) => entry.label === "Audit snapshot");
      const parsed = audit ? parseAuditSnapshot(audit.data) : null;
      tones.set(project.id, parsed ? healthOf(parsed.findings) : "muted");
    }
    return { projects: list, health: tones };
  });

  return (
    <AppShell>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">Проекты</h1>
          <span className="text-sm text-muted-foreground">{projectCountLabel(projects.length)}</span>
        </div>
        <Link
          href="/projects/new"
          className="inline-flex min-h-11 items-center rounded-md bg-foreground px-4 text-sm font-medium text-background hover:opacity-90"
        >
          Создать проект
        </Link>
      </div>
      {projects.length === 0 ? (
        <Card className="mt-6 max-w-xl rounded-lg border border-border bg-card p-6">
          <h2 className="font-medium text-foreground/90">Добавьте первый сайт</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Укажите домен и параметры проверки, чтобы начать аудит и мониторинг.
          </p>
          <div className="mt-4"><ProjectForm /></div>
        </Card>
      ) : (
        <div className="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-2">
          {projects.map((project) => (
            <Link
              key={project.id}
              href={`/projects/${project.id}` as Route}
              className="group min-w-0 rounded-lg border border-border bg-card p-4 transition-colors hover:border-success/30 hover:bg-success/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-success"
            >
              <div className="flex min-w-0 flex-wrap items-start justify-between gap-x-3 gap-y-2">
                <span className="min-w-0 wrap-anywhere text-base font-semibold text-foreground group-hover:text-success">
                  {project.name}
                </span>
                <span className={`inline-flex shrink-0 items-center gap-2 rounded-full px-2.5 py-1 text-xs font-medium ${HEALTH_BADGE[health.get(project.id) ?? "muted"]}`}>
                  <span aria-hidden="true" className={`inline-block size-2 rounded-full ${HEALTH_DOT[health.get(project.id) ?? "muted"]}`} />
                  {HEALTH_TITLE[health.get(project.id) ?? "muted"]}
                </span>
              </div>
              <div className="mt-2 min-w-0 wrap-anywhere text-sm text-muted-foreground">{project.domain}</div>
              <div className="mt-3 text-xs text-muted-foreground">
                {project.settings.region?.[0]
                  ? `Регион: ${project.settings.region.join(", ")}`
                  : "Регион не задан"}
              </div>
            </Link>
          ))}
        </div>
      )}
    </AppShell>
  );
}
