import Link from "next/link";
import type { Route } from "next";
import { listPipelines } from "@seo/tools";
import { requireUser } from "@/lib/session";
import AppShell from "@/components/app-shell";
import InfoHint from "@/components/info-hint";

export const dynamic = "force-dynamic";

/** Каталог сценариев (§16): карточки с описанием, запуск — на странице карточки. */
export default async function ScenariosPage() {
  await requireUser();
  const pipelines = listPipelines();

  return (
    <AppShell>
      <h1 className="text-xl font-semibold text-zinc-900">Готовые сценарии</h1>
      <p className="mt-1 text-sm text-zinc-600">
        Цепочки проверок и отчётов: краулер, аудит, анализ и выгрузка выполняются автоматически.
        Значок «?» объясняет, что сделает каждый сценарий. Собрать свою цепочку можно во вкладке
        «Свои сценарии» внутри проекта.
      </p>
      <div className="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {pipelines.map((pipeline) => (
          <Link
            key={pipeline.id}
            href={`/scenarios/${pipeline.id}` as Route}
            className="group relative rounded-lg border border-zinc-200 bg-white p-4 hover:border-emerald-300 hover:bg-emerald-50/30"
          >
            <div className="flex items-start justify-between">
              <div>
                <span className="font-medium text-zinc-800">{pipeline.titleRu}</span>
                <span className="ml-2 rounded bg-zinc-100 px-2 py-0.5 text-xs text-zinc-500">
                  {pipeline.stepCount} шагов
                </span>
              </div>
              <InfoHint title={pipeline.titleRu} description={pipeline.descriptionRu} />
            </div>
            <p className="mt-1 text-sm text-zinc-600">{pipeline.descriptionRu}</p>
          </Link>
        ))}
      </div>
    </AppShell>
  );
}
