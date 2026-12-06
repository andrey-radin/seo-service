import Link from "next/link";
import { notFound } from "next/navigation";
import type { Route } from "next";
import { NotFoundError, assertProjectAccess } from "@seo/db";
import { requireUser } from "@/lib/session";
import { getDb, withWorkspace } from "@/lib/db";
import ProjectForm from "@/components/project-form";
import ProjectManagementActions from "@/components/project-management-actions";
import ProjectIntegrationsPanel from "@/components/project-integrations-panel";

export const dynamic = "force-dynamic";

function ActionLink({
  href,
  title,
  description,
}: {
  href: string;
  title: string;
  description: string;
}) {
  return (
    <Link
      href={href as Route}
      className="rounded-lg border border-border p-3 hover:border-emerald-500/30 hover:bg-emerald-500/10/30"
    >
      <div className="text-sm font-medium text-foreground/90">{title}</div>
      <p className="mt-1 text-xs text-muted-foreground">{description}</p>
    </Link>
  );
}

export default async function ProjectSettingsPage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;
  const user = await requireUser();
  const actor = { userId: user.id, workspaceId: user.workspaceId, role: user.role };
  let project;
  try {
    project = await withWorkspace(user.workspaceId, () =>
      assertProjectAccess(getDb(), actor, projectId),
    );
  } catch (error) {
    if (error instanceof NotFoundError) notFound();
    throw error;
  }

  const toolHref = (toolId: string): Route => `/tools/${toolId}?project=${projectId}` as Route;

  return (
    <>
      <h2 className="text-lg font-semibold text-foreground">Настройки проекта</h2>
      <p className="mt-1 text-sm text-muted-foreground">Параметры сайта, данные, интеграции и опасные действия.</p>

      <section className="mt-5 rounded-lg border border-border bg-card p-4">
        <h3 className="text-base font-medium text-muted-foreground">Основные параметры</h3>
        <div className="mt-3"><ProjectForm project={project} /></div>
      </section>

      <section className="mt-5 rounded-lg border border-border bg-card p-4">
        <h3 className="text-base font-medium text-muted-foreground">Данные проекта</h3>
        <p className="mt-1 text-xs text-muted-foreground">Импорт и справочники остаются в контексте выбранного сайта.</p>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <ActionLink href={toolHref("topvisor_import")} title="Импорт TopVisor" description="Загрузить ядро, частоты и позиции из CSV/XLSX." />
          <ActionLink href={toolHref("list_import")} title="Импорт списка" description="Фразы, URL или произвольный список." />
          <ActionLink href={toolHref("url_groups")} title="Группы URL" description="Создать группу продвигаемых страниц." />
          <ActionLink href={toolHref("project_events")} title="События проекта" description="Отметить правку, релиз или кампанию на таймлайне." />
        </div>
      </section>

      <section className="mt-5 rounded-lg border border-border bg-card p-4">
        <h3 className="text-base font-medium text-muted-foreground">Интеграции и технические файлы</h3>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <ActionLink href={toolHref("traffic_sync")} title="Трафик и цели" description="Синхронизировать Метрику/GSC для KPI." />
          <ActionLink href={toolHref("generators")} title="Генераторы" description="robots.txt, sitemap.xml, JSON-LD и UTM." />
          <ActionLink href={toolHref("embedding_build")} title="Обновить поиск по проекту" description="Перестроить векторные подписи для чата." />
        </div>
      </section>

      <section className="mt-5 rounded-lg border border-border bg-card p-4">
        <h3 className="text-base font-medium text-muted-foreground">Экспорт и удаление</h3>
        <div className="mt-3">
          <ProjectIntegrationsPanel projectId={projectId} />
          <ProjectManagementActions projectId={projectId} domain={project.domain} />
        </div>
      </section>
    </>
  );
}
