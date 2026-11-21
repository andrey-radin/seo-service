import Link from "next/link";
import { notFound } from "next/navigation";
import { listAccessibleProjects } from "@seo/db";
import { PipelineNotFoundError } from "@seo/tools";
import { requireUser } from "@/lib/session";
import { getDb } from "@/lib/db";
import { pipelineFormSpec } from "@/lib/tool-form";
import AppShell from "@/components/app-shell";
import RunForm from "@/components/run-form";

export const dynamic = "force-dynamic";

/** Форма запуска сценария (§16): шаги собираются оркестратором в worker. */
export default async function ScenarioRunPage({
  params,
}: {
  params: Promise<{ templateId: string }>;
}) {
  const { templateId } = await params;
  const user = await requireUser();

  let spec;
  try {
    spec = pipelineFormSpec(templateId);
  } catch (error) {
    if (error instanceof PipelineNotFoundError) notFound();
    throw error;
  }

  const projects = await listAccessibleProjects(getDb(), {
    userId: user.id,
    workspaceId: user.workspaceId,
    role: user.role,
  });

  return (
    <AppShell>
      <Link href="/tools" className="text-sm text-zinc-500 hover:text-zinc-700">
        ← Инструменты
      </Link>
      <h1 className="mt-2 text-xl font-semibold text-zinc-900">{spec.titleRu}</h1>
      <p className="mt-1 text-sm text-zinc-600">{spec.descriptionRu}</p>
      <div className="mt-6 max-w-2xl rounded-lg border border-zinc-200 bg-white p-4">
        <RunForm
          spec={spec}
          projects={projects.map((project) => ({
            id: project.id,
            name: project.name,
            domain: project.domain,
          }))}
        />
      </div>
    </AppShell>
  );
}
