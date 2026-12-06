"use client";

import Link from "next/link";
import type { Route } from "next";
import { useState, type FormEvent } from "react";
import type { ForecastOption } from "@/lib/forecast-options";

interface ForecastResult {
  forecastPeriodDays: 30;
  clickRanges: Record<"conservative" | "base" | "upside", { min: number; max: number }> | null;
  confidence: "low" | "medium" | "high";
  assumptions: string[];
  missingSignals: string[];
  priorityScore: number | null;
}

const inputClass = "mt-1 w-full rounded-lg border border-border px-2 py-1.5 text-sm";

export default function ForecastPlanner({ projectId, options }: { projectId: string; options: ForecastOption[] }) {
  const [phrase, setPhrase] = useState(options[0]?.phrase ?? "");
  const selected = options.find((option) => option.phrase === phrase) ?? options[0];
  const [baselineClicks, setBaselineClicks] = useState(0);
  const [businessValue, setBusinessValue] = useState(selected?.businessValue ?? 50);
  const [currentPosition, setCurrentPosition] = useState(selected?.currentPosition ?? 20);
  const [domainAuthority, setDomainAuthority] = useState(50);
  const [effort, setEffort] = useState(5);
  const [competitorStrength, setCompetitorStrength] = useState(selected?.competitorStrength ?? 50);
  const [result, setResult] = useState<ForecastResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  function choosePhrase(value: string) {
    setPhrase(value);
    const next = options.find((option) => option.phrase === value);
    setBusinessValue(next?.businessValue ?? 50);
    setCurrentPosition(next?.currentPosition ?? 20);
    setCompetitorStrength(next?.competitorStrength ?? 50);
    setResult(null);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected) return;
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(`/api/projects/${projectId}/forecast`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          queryFrequency: selected.queryFrequency,
          baselineClicks,
          businessValue,
          currentPosition,
          domainAuthority,
          effort,
          competitorStrength,
        }),
      });
      const data = await response.json() as { forecast?: ForecastResult; error?: string; issues?: string[] };
      if (!response.ok || !data.forecast) throw new Error(data.error ?? data.issues?.join("; ") ?? "Не удалось построить прогноз");
      setResult(data.forecast);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Ошибка сети");
    } finally {
      setLoading(false);
    }
  }

  if (!selected) {
    return (
      <div className="rounded-lg border border-border bg-card p-4 text-sm text-muted-foreground">
        <p>Нет фраз с измеренной частотностью. Сначала соберите семантику — сценарий «Семантика» соберёт подсказки, частотность Wordstat и кластеры.</p>
        <Link
          href={`/scenarios/semantics?project=${projectId}` as Route}
          className="mt-3 inline-block rounded-md bg-success px-3 py-1.5 text-sm font-medium text-white hover:opacity-90"
        >
          Собрать семантику →
        </Link>
      </div>
    );
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[380px_1fr]">
      <form onSubmit={submit} className="rounded-lg border border-border bg-card p-4">
        <label className="block text-sm text-foreground/80">Запрос
          <select value={phrase} onChange={(event) => choosePhrase(event.target.value)} className={inputClass}>
            {options.map((option) => <option key={option.phrase} value={option.phrase}>{option.phrase} · {option.queryFrequency}</option>)}
          </select>
        </label>
        <div className="mt-3 grid grid-cols-2 gap-3">
          <label className="text-xs text-muted-foreground">Частотность / 30д
            <input className={inputClass} value={selected.queryFrequency} readOnly />
          </label>
          <label className="text-xs text-muted-foreground">Baseline клики / 30д
            <input className={inputClass} type="number" min={0} value={baselineClicks} onChange={(event) => setBaselineClicks(Number(event.target.value))} required />
          </label>
          <label className="text-xs text-muted-foreground">Текущая позиция
            <input className={inputClass} type="number" min={1} value={currentPosition} onChange={(event) => setCurrentPosition(Number(event.target.value))} required />
          </label>
          <label className="text-xs text-muted-foreground">Бизнес-ценность, 0–100
            <input className={inputClass} type="number" min={0} max={100} value={businessValue} onChange={(event) => setBusinessValue(Number(event.target.value))} required />
          </label>
          <label className="text-xs text-muted-foreground">Сила домена, 0–100
            <input className={inputClass} type="number" min={0} max={100} value={domainAuthority} onChange={(event) => setDomainAuthority(Number(event.target.value))} required />
          </label>
          <label className="text-xs text-muted-foreground">Конкуренты, 0–100
            <input className={inputClass} type="number" min={0} max={100} value={competitorStrength} onChange={(event) => setCompetitorStrength(Number(event.target.value))} required />
          </label>
          <label className="text-xs text-muted-foreground">Трудозатраты, 1–10
            <input className={inputClass} type="number" min={1} max={10} value={effort} onChange={(event) => setEffort(Number(event.target.value))} required />
          </label>
        </div>
        <p className="mt-3 text-xs text-muted-foreground">Baseline, сила домена и бизнес-ценность — явные допущения. Частотность и позиция взяты из сохранённых данных.</p>
        {error && <p className="mt-3 rounded-md bg-danger/10 p-2 text-sm text-danger">{error}</p>}
        <button type="submit" disabled={loading} className="mt-4 rounded-md bg-emerald-600 px-3 py-2 text-sm text-white hover:bg-emerald-500 disabled:opacity-50">
          {loading ? "Считаю…" : "Построить прогноз"}
        </button>
      </form>
      <section className="rounded-lg border border-border bg-card p-4">
        {!result ? (
          <p className="text-sm text-muted-foreground">Прогноз появится после явного ввода baseline и допущений. Это диапазоны планирования, а не гарантия.</p>
        ) : (
          <>
            <h2 className="font-medium text-foreground">Результат · confidence: {result.confidence}</h2>
            <div className="mt-3 grid gap-3 sm:grid-cols-3">
              {result.clickRanges ? Object.entries(result.clickRanges).map(([scenario, range]) => (
                <div key={scenario} className="rounded-md bg-muted p-3">
                  <div className="text-xs text-muted-foreground">{scenario}</div>
                  <div className="mt-1 text-lg font-semibold text-foreground">{range.min}–{range.max}</div>
                  <div className="text-xs text-muted-foreground">кликов / 30 дней</div>
                </div>
              )) : <p className="text-sm text-warning">Диапазоны недоступны: не хватает частотности или baseline.</p>}
            </div>
            <p className="mt-3 text-sm text-foreground/80">Priority score: {result.priorityScore ?? "н/д"}</p>
            <h3 className="mt-4 text-sm font-medium text-foreground">Допущения</h3>
            <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-muted-foreground">{result.assumptions.map((item) => <li key={item}>{item}</li>)}</ul>
            {result.missingSignals.length > 0 && <p className="mt-3 text-xs text-warning">Не хватает: {result.missingSignals.join(", ")}.</p>}
          </>
        )}
      </section>
    </div>
  );
}
