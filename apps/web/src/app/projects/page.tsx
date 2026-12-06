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
  danger: "есть критичные находки",
  warning: "есть предупреждения",
  success: "критичных находок нет",
  muted: "аудит ещё не запускался",
};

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
        <h1 className="text-2xl font-semibold tracking-tight text-foreground">Проекты</h1>
        <Link
          href="/projects/new"
          className="rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500"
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
              className="rounded-lg border border-border bg-card p-4 hover:border-success/30 hover:bg-emerald-500/10/30"
            >
              <div className="flex items-center gap-2">
                <span
                  className={`inline-block h-2 w-2 shrink-0 rounded-full ${HEALTH_DOT[health.get(project.id) ?? "muted"]}`}
                  title={HEALTH_TITLE[health.get(project.id) ?? "muted"]}
                  aria-label={HEALTH_TITLE[health.get(project.id) ?? "muted"]}
                />
                <div className="font-medium text-foreground/90">{project.name}</div>
              </div>
              <div className="mt-1 text-sm text-muted-foreground">{project.domain}</div>
              <div className="mt-2 text-xs text-muted-foreground">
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
