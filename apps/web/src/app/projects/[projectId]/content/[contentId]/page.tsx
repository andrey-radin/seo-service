import Link from "next/link";
import type { Route } from "next";
import { notFound } from "next/navigation";
import { NotFoundError, assertProjectAccess, getContentDetail, listPublications } from "@seo/db";
import ContentDetail from "@/components/content-detail";
import { requireUser } from "@/lib/session";
import { getDb, withWorkspace } from "@/lib/db";
import { contentDetailView } from "@/lib/content-dto";
import { listContentCredentialChoices, listContentPublicationTargets } from "@/lib/content-publication-targets";

export const dynamic = "force-dynamic";

export default async function ContentDetailPage({ params }: {
  params: Promise<{ projectId: string; contentId: string }>;
}) {
  const { projectId, contentId } = await params;
  const user = await requireUser();
  const actor = { userId: user.id, workspaceId: user.workspaceId, role: user.role };
  try {
    const data = await withWorkspace(user.workspaceId, async () => {
      const db = getDb();
      const project = await assertProjectAccess(db, actor, projectId);
      const content = await getContentDetail(db, actor, contentId);
      if (content.item.projectId !== projectId) throw new NotFoundError("Content item not found");
      const publications = await listPublications(db, { itemId: contentId, limit: 100 });
      const targets = await listContentPublicationTargets(db, actor, projectId);
      const credentials = await listContentCredentialChoices(db, actor, projectId);
      return { project, view: contentDetailView({ content, publications, targets, credentials }) };
    });
    const { project, view } = data;
    return (
      <>
        <Link href={`/projects/${projectId}/content` as Route} className="text-sm text-muted-foreground hover:text-foreground/80">← Контент проекта</Link>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight text-foreground">Карточка статьи</h1>
        <p className="mt-1 text-sm text-muted-foreground">{project.name} · {project.domain}</p>
        <ContentDetail projectId={projectId} initialDetail={view} currentUserId={user.id} />
      </>
    );
  } catch (error) {
    if (error instanceof NotFoundError) notFound();
    throw error;
  }
}
