import Link from "next/link";
import type { Route } from "next";
import { requireUser } from "@/lib/session";
import AppShell from "@/components/app-shell";
import InfoHint from "@/components/info-hint";
import { listTools, listPipelines } from "@seo/tools";

export const dynamic = "force-dynamic";

/** Карточки инструментов и сценариев из реестра §15; запуск — на странице карточки. */
export default async function ToolsPage() {
  await requireUser();
  const tools = listTools();
  const pipelines = listPipelines();

  return (
    <AppShell>
      <h1 className="text-xl font-semibold text-zinc-900">Инструменты</h1>
      <p className="mt-1 text-sm text-zinc-600">
        Нажмите на карточку, чтобы открыть форму запуска. Значок «?» — что делает
        инструмент и какой результат вы получите.
      </p>
      <section className="mt-6">
        <h2 className="text-base font-medium text-zinc-500">Инструменты</h2>
        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
          {tools.map((tool) => (
            <Link
              key={tool.id}
              href={`/tools/${tool.id}` as Route}
              className="group relative rounded-lg border border-zinc-200 bg-white p-4 hover:border-emerald-300 hover:bg-emerald-50/30"
            >
              <div className="flex items-center justify-between">
                <span className="font-medium text-zinc-800">{tool.titleRu}</span>
                <span className="flex items-center gap-2">
                  <span className="rounded bg-zinc-100 px-2 py-0.5 text-xs text-zinc-500">
                    {tool.tier}
                  </span>
                  <InfoHint title={tool.titleRu} description={tool.descriptionRu} />
                </span>
              </div>
              <p className="mt-1 text-sm text-zinc-600">{tool.descriptionRu}</p>
            </Link>
          ))}
        </div>
      </section>
      <section className="mt-8">
        <h2 className="text-base font-medium text-zinc-500">Сценарии</h2>
        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
          {pipelines.map((pipeline) => (
            <Link
              key={pipeline.id}
              href={`/scenarios/${pipeline.id}` as Route}
              className="group relative rounded-lg border border-zinc-200 bg-white p-4 hover:border-emerald-300 hover:bg-emerald-50/30"
            >
              <div className="flex items-center justify-between">
                <span className="font-medium text-zinc-800">{pipeline.titleRu}</span>
                <span className="flex items-center gap-2">
                  <span className="rounded bg-zinc-100 px-2 py-0.5 text-xs text-zinc-500">
                    {pipeline.stepCount} шагов
                  </span>
                  <InfoHint title={pipeline.titleRu} description={pipeline.descriptionRu} />
                </span>
              </div>
              <p className="mt-1 text-sm text-zinc-600">{pipeline.descriptionRu}</p>
            </Link>
          ))}
        </div>
      </section>
    </AppShell>
  );
}
