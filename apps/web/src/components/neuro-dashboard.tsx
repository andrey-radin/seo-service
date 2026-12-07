import type { NeuroDashboardModel, NeuroPromptRow } from "@/lib/neuro-dashboard";
import type { EngineMetricDelta } from "@seo/neuro";
import { engineLabel } from "@/lib/engine-labels";
import { Card } from "@/components/ui/card";

/**
 * GEO command center — серверный рендер, без клиентского JS.
 * Спека: docs/specs/neuro-dashboard.md.
 */

const NA = "н/д";

function pct(value: number | null | undefined): string {
  return value == null ? NA : `${Math.round(value * 100)}%`;
}

function signedPct(value: number | null | undefined): string {
  if (value == null) return "—";
  const points = Math.round(value * 100);
  return `${points > 0 ? "+" : ""}${points} п.п.`;
}

function deltaClass(value: number | null | undefined): string {
  if (value == null || value === 0) return "text-muted-foreground";
  return value > 0 ? "text-success" : "text-danger";
}

function fmtFreq(value: number | null): string {
  return value == null ? "—" : value.toLocaleString("ru-RU");
}

function sentimentLabel(value: number | null): string {
  if (value == null) return NA;
  const rounded = Math.round(value * 100) / 100;
  return `${rounded > 0 ? "+" : ""}${rounded}`;
}

/** Взвешенное по promptsChecked среднее метрики движков + дельта. */
function engineAggregate(
  engines: readonly EngineMetricDelta[],
  pick: (row: EngineMetricDelta) => number | null,
  pickDelta: (row: EngineMetricDelta) => number | null,
): { value: number | null; delta: number | null } {
  let sum = 0;
  let weight = 0;
  let deltaSum = 0;
  let deltaWeight = 0;
  for (const row of engines) {
    const w = Math.max(0, row.promptsChecked);
    const value = pick(row);
    if (value !== null && w > 0) {
      sum += value * w;
      weight += w;
    }
    const delta = pickDelta(row);
    if (delta !== null && w > 0) {
      deltaSum += delta * w;
      deltaWeight += w;
    }
  }
  return {
    value: weight === 0 ? null : sum / weight,
    delta: deltaWeight === 0 ? null : deltaSum / deltaWeight,
  };
}

function KpiCard(props: {
  label: string;
  value: string;
  delta?: string;
  deltaClassName?: string;
  hint?: string;
}) {
  return (
    <Card className="rounded-lg border border-border bg-card p-3">
      <div className="text-xs text-muted-foreground">{props.label}</div>
      <div className="mt-1 text-xl font-semibold text-foreground">{props.value}</div>
      {props.delta && (
        <div className={`mt-0.5 text-xs ${props.deltaClassName ?? "text-muted-foreground"}`}>
          {props.delta}
        </div>
      )}
      {props.hint && <div className="mt-0.5 text-xs text-muted-foreground">{props.hint}</div>}
    </Card>
  );
}

function PromptRow({ row }: { row: NeuroPromptRow }) {
  const rank = row.brandRank === null ? "—" : row.brandRank === 1 ? "1-е" : `${Math.round(row.brandRank)}-е`;
  return (
    <tr className="border-t border-border/60 align-top">
      <td className="max-w-md px-3 py-2 text-sm text-foreground">
        <div className="break-words">{row.text}</div>
        <div className="mt-0.5 text-xs text-muted-foreground">
          {row.ok > 0 ? `${row.ok} пров.` : "нет проверок"}
          {row.engines > 0 ? ` · ${row.engines} движ.` : ""}
        </div>
      </td>
      <td className="px-3 py-2 text-sm text-muted-foreground">{row.setName || "—"}</td>
      <td className="px-3 py-2 text-sm tabular-nums text-foreground">{fmtFreq(row.freq)}</td>
      <td className="px-3 py-2 text-sm tabular-nums text-foreground">{pct(row.mentionRate)}</td>
      <td className="px-3 py-2 text-sm tabular-nums text-foreground">{pct(row.citationRate)}</td>
      <td className="px-3 py-2 text-sm tabular-nums text-foreground">{rank}</td>
      <td className={`px-3 py-2 text-sm tabular-nums ${deltaClass(row.mentionRateDelta)}`}>
        {signedPct(row.mentionRateDelta)}
      </td>
    </tr>
  );
}

export default function NeuroDashboard({ model }: { model: NeuroDashboardModel }) {
  if (!model.hasChecks) {
    return (
      <section className="mt-6 rounded-lg border border-border bg-card p-4">
        <h2 className="font-medium text-foreground">Нейро-видимость (GEO)</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          Проверок в нейросетях пока нет. Создайте набор промптов ниже и запустите
          мониторинг — здесь появятся видимость бренда, цитирования и позиции по
          движкам.
        </p>
      </section>
    );
  }

  const citation = engineAggregate(model.engines, (row) => row.citationRate, (row) => row.citationRateDelta);
  const sov = engineAggregate(model.engines, (row) => row.sov, (row) => row.sovDelta);
  const geoRank = engineAggregate(model.engines, (row) => row.geoRank === null ? null : -row.geoRank, (row) => row.geoRankDelta === null ? null : -row.geoRankDelta);
  const sentiment = engineAggregate(model.engines, (row) => row.sentimentScore, (row) => row.sentimentDelta);

  const weightedValue = model.weighted.value;
  const weightedHint =
    model.weighted.value === null
      ? "нет промптов с частотой"
      : `по частоте · ${model.freqCoverage.covered}/${model.freqCoverage.total} промптов`;

  return (
    <section className="mt-6" aria-labelledby="neuro-dashboard-title">
      <h2 id="neuro-dashboard-title" className="font-medium text-foreground">
        Нейро-видимость (GEO)
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">
        Последние проверки по накопленной базе ai_checks. «н/д» — данных пока
        недостаточно, это не ноль.
      </p>

      <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <KpiCard
          label="Видимость (взвеш.)"
          value={pct(weightedValue)}
          hint={weightedHint}
        />
        <KpiCard
          label="Цитирование сайта"
          value={pct(citation.value)}
          delta={signedPct(citation.delta)}
          deltaClassName={deltaClass(citation.delta)}
        />
        <KpiCard
          label="Share of Voice"
          value={pct(sov.value)}
          delta={signedPct(sov.delta)}
          deltaClassName={deltaClass(sov.delta)}
        />
        <KpiCard
          label="GEO Rank"
          value={geoRank.value === null ? NA : String(Math.round(-geoRank.value))}
          delta={geoRank.delta === null ? undefined : `${-geoRank.delta > 0 ? "+" : ""}${Math.round(-geoRank.delta)}`}
          deltaClassName={geoRank.delta === null ? undefined : geoRank.delta > 0 ? "text-success" : geoRank.delta < 0 ? "text-danger" : "text-muted-foreground"}
          hint="меньше = выше"
        />
        <KpiCard
          label="Тональность"
          value={sentimentLabel(sentiment.value)}
          delta={sentiment.delta === null ? undefined : `${sentiment.delta > 0 ? "+" : ""}${Math.round(sentiment.delta * 100) / 100}`}
          deltaClassName={sentiment.delta === null ? undefined : sentiment.delta > 0 ? "text-success" : sentiment.delta < 0 ? "text-danger" : "text-muted-foreground"}
        />
      </div>

      <div className="mt-4 overflow-x-auto rounded-lg border border-border bg-card">
        <table className="w-full min-w-[720px] text-left">
          <thead>
            <tr className="text-xs uppercase tracking-wide text-muted-foreground">
              <th className="px-3 py-2 font-medium">Движок</th>
              <th className="px-3 py-2 font-medium">Видимость</th>
              <th className="px-3 py-2 font-medium">Цитирование</th>
              <th className="px-3 py-2 font-medium">SoV</th>
              <th className="px-3 py-2 font-medium">GEO Rank</th>
              <th className="px-3 py-2 font-medium">Тональность</th>
              <th className="px-3 py-2 font-medium">Промптов</th>
              <th className="px-3 py-2 font-medium">Δ видимости</th>
            </tr>
          </thead>
          <tbody>
            {model.engines.map((row) => (
              <tr key={row.engine} className="border-t border-border/60">
                <td className="px-3 py-2 text-sm font-medium text-foreground">{engineLabel(row.engine)}</td>
                <td className="px-3 py-2 text-sm tabular-nums text-foreground">{pct(row.mentionRate)}</td>
                <td className="px-3 py-2 text-sm tabular-nums text-foreground">{pct(row.citationRate)}</td>
                <td className="px-3 py-2 text-sm tabular-nums text-foreground">{pct(row.sov)}</td>
                <td className="px-3 py-2 text-sm tabular-nums text-foreground">
                  {row.geoRank === null ? NA : Math.round(row.geoRank)}
                </td>
                <td className="px-3 py-2 text-sm tabular-nums text-foreground">{sentimentLabel(row.sentimentScore)}</td>
                <td className="px-3 py-2 text-sm tabular-nums text-muted-foreground">{row.promptsChecked}</td>
                <td className={`px-3 py-2 text-sm tabular-nums ${deltaClass(row.mentionRateDelta)}`}>
                  {signedPct(row.mentionRateDelta)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="mt-4 overflow-x-auto rounded-lg border border-border bg-card">
        <table className="w-full min-w-[860px] text-left">
          <thead>
            <tr className="text-xs uppercase tracking-wide text-muted-foreground">
              <th className="px-3 py-2 font-medium">Промпт</th>
              <th className="px-3 py-2 font-medium">Набор</th>
              <th className="px-3 py-2 font-medium">Частота</th>
              <th className="px-3 py-2 font-medium">Видимость</th>
              <th className="px-3 py-2 font-medium">Цитир.</th>
              <th className="px-3 py-2 font-medium">Позиция</th>
              <th className="px-3 py-2 font-medium">Тренд</th>
            </tr>
          </thead>
          <tbody>
            {model.prompts.map((row) => (
              <PromptRow key={row.promptId} row={row} />
            ))}
          </tbody>
        </table>
        {model.prompts.length === 0 && (
          <p className="px-3 py-4 text-sm text-muted-foreground">
            Промптов в наборах нет — добавьте их в разделе «Наборы промптов» ниже.
          </p>
        )}
        {model.prompts.some((row) => row.freq === null) && (
          <p className="border-t border-border/60 px-3 py-2 text-xs text-muted-foreground">
            Частота (Wordstat) известна не для всех промптов — «—» значит, что
            фраза не найдена в собранной семантике. Запустите сценарий «Семантика»,
            чтобы покрыть больше промптов.
          </p>
        )}
      </div>
    </section>
  );
}
