import Link from "next/link";
import type { Route } from "next";
import { Card } from "@/components/ui/card";

/**
 * Карточки последних GEO-срезов из манифестов запусков: трафик из ИИ и
 * восприятие бренда. Без данных — честный пустой статус со ссылкой на инструмент.
 */

export interface AiReferralSlice {
  runId: string;
  createdAt: string;
  totals?: { aiVisits?: number; aiUsers?: number; aiShare?: number; sourcesMatched?: number };
  sources?: Array<{ labelRu?: string; visits?: number }>;
}

export interface BrandPerceptionSlice {
  runId: string;
  createdAt: string;
  checks?: { total?: number; mentioning?: number };
  sentiment?: { positive?: number; negative?: number; neutral?: number; mixed?: number; unknown?: number };
  claims?: Array<{ claim?: string; tone?: string; count?: number }>;
}

const NA = "н/д";

function percent(value: number | undefined): string {
  return value === undefined ? NA : `${Math.round(value * 1000) / 10}%`;
}

export default function GeoInsights({
  projectId,
  aiReferrals,
  brandPerception,
}: {
  projectId: string;
  aiReferrals: AiReferralSlice | null;
  brandPerception: BrandPerceptionSlice | null;
}) {
  const negativeClaims = (brandPerception?.claims ?? [])
    .filter((claim) => claim.tone === "negative")
    .slice(0, 3);
  return (
    <section className="mt-6" aria-labelledby="geo-insights-title">
      <h2 id="geo-insights-title" className="font-medium text-foreground">ИИ-трафик и восприятие бренда</h2>
      <div className="mt-3 grid gap-4 lg:grid-cols-2">
        <Card className="rounded-xl border border-border bg-card p-4">
          <div className="flex items-baseline justify-between gap-2">
            <h3 className="text-sm font-semibold text-foreground">Трафик из ИИ-ассистентов</h3>
            <Link href={`/tools/ai_referral_traffic?project=${projectId}` as Route} className="text-xs text-muted-foreground hover:underline">
              Запустить →
            </Link>
          </div>
          {aiReferrals ? (
            <>
              <div className="mt-2 flex flex-wrap gap-x-6 gap-y-1 text-sm">
                <span>визиты: <b className="tabular-nums">{aiReferrals.totals?.aiVisits ?? NA}</b></span>
                <span>пользователи: <b className="tabular-nums">{aiReferrals.totals?.aiUsers ?? NA}</b></span>
                <span>доля ИИ: <b className="tabular-nums">{percent(aiReferrals.totals?.aiShare)}</b></span>
              </div>
              <ul className="mt-2 space-y-1 text-xs text-muted-foreground">
                {(aiReferrals.sources ?? []).slice(0, 3).map((source) => (
                  <li key={source.labelRu} className="flex justify-between">
                    <span>{source.labelRu}</span>
                    <span className="tabular-nums">{source.visits ?? 0}</span>
                  </li>
                ))}
                {(aiReferrals.sources ?? []).length === 0 && <li>переходов из ИИ за период нет</li>}
              </ul>
              <Link href={`/runs/${aiReferrals.runId}` as Route} className="mt-2 inline-block text-xs text-info hover:underline">
                Отчёт от {aiReferrals.createdAt.slice(0, 10)} →
              </Link>
            </>
          ) : (
            <p className="mt-2 text-sm text-muted-foreground">
              Нет данных: запустите инструмент, чтобы увидеть трафик из ChatGPT, Perplexity и Алисы.
            </p>
          )}
        </Card>

        <Card className="rounded-xl border border-border bg-card p-4">
          <div className="flex items-baseline justify-between gap-2">
            <h3 className="text-sm font-semibold text-foreground">Восприятие бренда</h3>
            <Link href={`/tools/brand_perception?project=${projectId}` as Route} className="text-xs text-muted-foreground hover:underline">
              Запустить →
            </Link>
          </div>
          {brandPerception ? (
            <>
              <div className="mt-2 flex flex-wrap gap-x-6 gap-y-1 text-sm">
                <span>проверок: <b className="tabular-nums">{brandPerception.checks?.total ?? NA}</b></span>
                <span>с упоминанием: <b className="tabular-nums">{brandPerception.checks?.mentioning ?? NA}</b></span>
              </div>
              <div className="mt-1 text-xs text-muted-foreground">
                позитив {brandPerception.sentiment?.positive ?? 0} · негатив {brandPerception.sentiment?.negative ?? 0} ·
                нейтрально {brandPerception.sentiment?.neutral ?? 0} · смешанно {brandPerception.sentiment?.mixed ?? 0}
              </div>
              {negativeClaims.length > 0 && (
                <ul className="mt-2 space-y-1 text-xs">
                  {negativeClaims.map((claim, index) => (
                    <li key={`${claim.claim}-${index}`} className="text-danger">
                      − {claim.claim} ({claim.count})
                    </li>
                  ))}
                </ul>
              )}
              <Link href={`/runs/${brandPerception.runId}` as Route} className="mt-2 inline-block text-xs text-info hover:underline">
                Отчёт от {brandPerception.createdAt.slice(0, 10)} →
              </Link>
            </>
          ) : (
            <p className="mt-2 text-sm text-muted-foreground">
              Нет данных: запустите инструмент, чтобы увидеть, что ИИ говорит о бренде.
            </p>
          )}
        </Card>
      </div>
    </section>
  );
}
