import Link from "next/link";
import type { Route } from "next";
import type { RecommendationView } from "@/lib/recommendations-dto";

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
        Открытых рекомендаций нет. Запустите «Советы по росту» в плане работ, чтобы собрать приоритеты.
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
            {recommendation.expiresAt ? <span>· до {new Date(recommendation.expiresAt).toLocaleDateString("ru-RU")}</span> : null}
          </div>
          <h2 className="mt-2 text-base font-semibold text-foreground">{recommendation.title}</h2>
          <p className="mt-1 text-sm text-muted-foreground">{recommendation.rationale}</p>
          {recommendation.itemId ? (
            <Link
              href={`/projects/${projectId}/content/${recommendation.itemId}` as Route}
              className="mt-3 inline-block text-sm text-emerald-400 hover:underline"
            >
              Открыть контент →
            </Link>
          ) : null}
        </article>
      ))}
    </div>
  );
}
