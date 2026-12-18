import Link from "next/link";
import type { Route } from "next";
import type { GrowthPriority } from "@/lib/growth";
import PageCardLink from "./page-card-link";
import { Badge } from "./ui/badge";

export default function RecommendationsList({
  projectId,
  priorities,
}: {
  projectId: string;
  priorities: GrowthPriority[];
}) {
  if (priorities.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-border bg-card p-6 text-sm text-muted-foreground">
        <p>Открытых рекомендаций нет. За 56 дней не найдено запросов на местах 11–30 с адресом страницы.</p>
        <p className="mt-1">Проверьте сбор позиций в разделе <Link className="underline" href={`/projects/${projectId}/monitoring` as Route}>«Мониторинг»</Link> или соберите рекомендации по данным проекта.</p>
        <Link
          href={`/tools/growth_advice?project=${projectId}` as Route}
          className="mt-3 inline-block rounded-md bg-success px-3 py-1.5 text-sm font-medium text-white hover:opacity-90"
        >
          Запустить «Советы по росту» →
        </Link>
      </div>
    );
  }

  return (
    <div className="divide-y divide-border border-y border-border text-sm wrap-anywhere">
      {priorities.map(({ id, label, period, title, reason, action, itemId, url }) => (
        <article key={id} className="grid gap-2 py-4 sm:grid-cols-[6rem_1fr]">
          <div><Badge tone={label === "P1" ? "danger" : label.startsWith("P") ? "neutral" : "success"}>{label}</Badge></div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
              <h3 className="text-base font-semibold">{title}</h3>
              <span className="text-xs text-muted-foreground tabular-nums">{period}</span>
            </div>
            <p className="mt-1 text-muted-foreground">{reason}</p>
            {url && <PageCardLink projectId={projectId} url={url} />}
            <p className="mt-1">{action}</p>
            <div className="mt-1 flex flex-wrap gap-x-5 font-medium">
              {itemId && <Link href={`/projects/${projectId}/content/${itemId}` as Route} className="py-2 hover:underline">Открыть контент →</Link>}
              <Link href={`/projects/${projectId}/chat?growth=${encodeURIComponent(id)}` as Route} prefetch={false}
                aria-label={`Подготовить вопрос в чате о приоритете «${title}»`} className="py-2 text-success hover:underline">
                Подготовить вопрос в чате →
              </Link>
            </div>
          </div>
        </article>
      ))}
    </div>
  );
}
