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
          <div
            key={pipeline.id}
            className="relative min-w-0 rounded-lg border border-border bg-card hover:border-success/30 hover:bg-success/10"
          >
            <Link
              href={`/scenarios/${pipeline.id}` as Route}
              className="flex h-full flex-col gap-2 rounded-lg p-4 wrap-anywhere"
            >
              <h2 className="pr-9 font-semibold text-foreground">{pipeline.titleRu}</h2>
              <p className="text-sm text-muted-foreground">{pipeline.descriptionRu}</p>
              <span className="mt-auto pt-2 text-xs font-medium text-muted-foreground tabular-nums">
                Шагов в сценарии · {pipeline.stepCount}
              </span>
            </Link>
            <div className="absolute top-4 right-4 wrap-anywhere [&_[role=tooltip]]:max-w-[calc(100vw-5rem)]">
              <InfoHint title={pipeline.titleRu} description={pipeline.descriptionRu} />
            </div>
          </div>
        ))}
      </div>
    </AppShell>
  );
}
