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
      <div className="rounded-xl border border-dashed border-zinc-300 bg-white p-6 text-sm text-zinc-600">
        Открытых рекомендаций нет. Запустите <code>growth_advice</code>, чтобы собрать evidence-based приоритеты.
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {recommendations.map((recommendation) => (
        <article key={recommendation.id} className="rounded-xl border border-zinc-200 bg-white p-4">
          <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-500">
            <span className="rounded bg-zinc-100 px-2 py-0.5 font-medium text-zinc-700">
              {PRIORITY_LABEL[recommendation.priority] ?? `P${recommendation.priority}`}
            </span>
            <span>{recommendation.type}</span>
            <span>· {recommendation.status}</span>
            {recommendation.expiresAt ? <span>· до {new Date(recommendation.expiresAt).toLocaleDateString("ru-RU")}</span> : null}
          </div>
          <h2 className="mt-2 text-base font-semibold text-zinc-900">{recommendation.title}</h2>
          <p className="mt-1 text-sm text-zinc-600">{recommendation.rationale}</p>
          {recommendation.itemId ? (
            <Link
              href={`/projects/${projectId}/content/${recommendation.itemId}` as Route}
              className="mt-3 inline-block text-sm text-emerald-700 hover:underline"
            >
              Открыть контент →
            </Link>
          ) : null}
        </article>
      ))}
    </div>
  );
}
