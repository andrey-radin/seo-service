import Link from "next/link";
import type { Route } from "next";
import type { RecommendationView } from "@/lib/recommendations-dto";
import { formatMskDate } from "@/lib/datetime";

const PRIORITY_LABEL: Record<number, string> = {
  1: "P1",
  2: "P2",
  3: "P3",
};

export default function RecommendationsList({
  projectId,
  recommendations,
}: {
  projectId: string;
  recommendations: RecommendationView[];
}) {
  if (recommendations.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-border bg-card p-6 text-sm text-muted-foreground">
        <p>Открытых рекомендаций нет.</p>
        <p className="mt-1">Запустите «Советы по росту» — инструмент соберёт приоритеты из накопленных данных проекта.</p>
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
    <div className="space-y-3">
      {recommendations.map((recommendation) => (
        <article key={recommendation.id} className="rounded-lg border border-border bg-card p-4">
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span className="rounded bg-muted px-2 py-0.5 font-medium text-foreground/80">
              {PRIORITY_LABEL[recommendation.priority] ?? `P${recommendation.priority}`}
            </span>
            <span>{recommendation.type}</span>
            <span>· {recommendation.status}</span>
            {recommendation.expiresAt ? <span>· до {formatMskDate(recommendation.expiresAt)}</span> : null}
          </div>
          <h2 className="mt-2 text-base font-semibold text-foreground">{recommendation.title}</h2>
          <p className="mt-1 text-sm text-muted-foreground">{recommendation.rationale}</p>
          {recommendation.itemId ? (
            <Link
              href={`/projects/${projectId}/content/${recommendation.itemId}` as Route}
              className="mt-3 inline-block text-sm text-success hover:underline"
            >
              Открыть контент →
            </Link>
          ) : null}
        </article>
      ))}
    </div>
  );
}
