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
      <h1 className="text-2xl font-semibold tracking-tight text-foreground">Готовые сценарии</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        Цепочки проверок и отчётов: краулер, аудит, анализ и выгрузка выполняются автоматически.
        Значок «?» объясняет, что сделает каждый сценарий. Собрать свою цепочку можно во вкладке
        «Свои сценарии» внутри проекта.
      </p>
      <div className="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {pipelines.map((pipeline) => (
          <Link
            key={pipeline.id}
            href={`/scenarios/${pipeline.id}` as Route}
            className="group relative rounded-lg border border-border bg-card p-4 hover:border-emerald-500/30 hover:bg-emerald-500/10/30"
          >
            <div className="flex items-start justify-between">
              <div>
                <span className="font-medium text-foreground/90">{pipeline.titleRu}</span>
                <span className="ml-2 rounded bg-muted px-2 py-0.5 text-xs text-muted-foreground">
                  {pipeline.stepCount} шагов
                </span>
              </div>
              <InfoHint title={pipeline.titleRu} description={pipeline.descriptionRu} />
            </div>
            <p className="mt-1 text-sm text-muted-foreground">{pipeline.descriptionRu}</p>
          </Link>
        ))}
      </div>
    </AppShell>
  );
}
