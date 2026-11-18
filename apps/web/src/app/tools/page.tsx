import { requireUser } from "@/lib/session";
import AppShell from "@/components/app-shell";
import { listTools, listPipelines } from "@seo/tools";

export const dynamic = "force-dynamic";

/** Карточки инструментов и сценариев из реестра §15. */
export default async function ToolsPage() {
  await requireUser();
  const tools = listTools();
  const pipelines = listPipelines();

  return (
    <AppShell>
      <h1 className="text-xl font-semibold text-zinc-900">Инструменты</h1>
      <section className="mt-6">
        <h2 className="text-sm font-medium text-zinc-500">Инструменты</h2>
        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
          {tools.map((tool) => (
            <div key={tool.id} className="rounded-lg border border-zinc-200 bg-white p-4">
              <div className="flex items-center justify-between">
                <span className="font-medium text-zinc-800">{tool.titleRu}</span>
                <span className="rounded bg-zinc-100 px-2 py-0.5 text-xs text-zinc-500">
                  {tool.tier}
                </span>
              </div>
              <p className="mt-1 text-sm text-zinc-600">{tool.descriptionRu}</p>
            </div>
          ))}
        </div>
      </section>
      <section className="mt-8">
        <h2 className="text-sm font-medium text-zinc-500">Сценарии</h2>
        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
          {pipelines.map((pipeline) => (
            <div key={pipeline.id} className="rounded-lg border border-zinc-200 bg-white p-4">
              <span className="font-medium text-zinc-800">{pipeline.titleRu}</span>
              <span className="ml-2 text-xs text-zinc-400">{pipeline.stepCount} шагов</span>
            </div>
          ))}
        </div>
      </section>
    </AppShell>
  );
}
