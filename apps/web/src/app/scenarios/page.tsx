import Link from "next/link";
import type { Route } from "next";
import { listPipelines } from "@seo/tools";
import { requireUser } from "@/lib/session";
import AppShell from "@/components/app-shell";

export const dynamic = "force-dynamic";

/** Каталог сценариев (§16): карточки с числом шагов, запуск — на карточке. */
export default async function ScenariosPage() {
  await requireUser();
  const pipelines = listPipelines();

  return (
    <AppShell>
      <h1 className="text-xl font-semibold text-zinc-900">Сценарии</h1>
      <p className="mt-1 text-sm text-zinc-600">
        Многошаговые прогоны: краулер + проверки + отчёт собираются оркестратором автоматически.
      </p>
      <div className="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {pipelines.map((pipeline) => (
          <Link
            key={pipeline.id}
            href={`/scenarios/${pipeline.id}` as Route}
            className="rounded-lg border border-zinc-200 bg-white p-4 hover:border-emerald-300 hover:bg-emerald-50/30"
          >
            <div className="flex items-center justify-between">
              <span className="font-medium text-zinc-800">{pipeline.titleRu}</span>
              <span className="rounded bg-zinc-100 px-2 py-0.5 text-xs text-zinc-500">
                {pipeline.stepCount} шагов
              </span>
            </div>
            <p className="mt-2 text-xs text-zinc-400">{pipeline.specId} → запустить</p>
          </Link>
        ))}
      </div>
    </AppShell>
  );
}
