"use client";

import { useEffect, useMemo, useState } from "react";
import { engineLabel } from "@/lib/engine-labels";
import { splitHighlights, type HighlightTerm } from "@/lib/highlight";

/**
 * Экран «Ответы»: полные тексты последних ИИ-ответов по промпту, по карточке
 * на движок. Бренд и конкуренты подсвечиваются, источники показываются с
 * позициями, качество цитирования и тональность — бейджами.
 */

export interface NeuroAnswersPrompt {
  id: string;
  text: string;
}

export interface NeuroAnswersSet {
  id: string;
  name: string;
  brand: string;
  domain: string;
  competitors: string[];
  prompts: NeuroAnswersPrompt[];
}

interface NeuroAnswer {
  engine: string;
  promptText: string;
  checkedAt: string;
  answerText: string | null;
  sources: Array<{ url: string; domain: string; title?: string; position: number }>;
  brandMentions: Record<string, unknown>;
  competitorMentions: Record<string, unknown>;
  siteCited: boolean;
  siteSourcePosition: number | null;
  citationQuality: string;
  sentiment: string | null;
  sentimentScore: number | null;
}

const QUALITY_LABELS: Record<string, string> = {
  primary_source: "Первичный источник",
  listed_among_others: "Среди источников",
  passing_mention: "Упоминание",
  negative: "Негатив",
  unknown: "Качество н/д",
};

const SENTIMENT_LABELS: Record<string, string> = {
  positive: "позитив",
  negative: "негатив",
  neutral: "нейтрально",
  mixed: "смешанно",
};

const selectClass = "mt-1 block rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground";

function shortUrl(value: string): string {
  try {
    const url = new URL(value);
    return `${url.hostname}${url.pathname === "/" ? "" : url.pathname}`.slice(0, 80);
  } catch {
    return value.slice(0, 80);
  }
}

export default function NeuroAnswers({
  projectId,
  sets,
}: {
  projectId: string;
  sets: NeuroAnswersSet[];
}) {
  const promptOptions = useMemo(
    () => sets.flatMap((set) => set.prompts.map((prompt) => ({ ...prompt, setId: set.id }))),
    [sets],
  );
  const [promptId, setPromptId] = useState(promptOptions[0]?.id ?? "");
  const [answers, setAnswers] = useState<NeuroAnswer[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!promptId) {
      setAnswers([]);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    fetch(`/api/projects/${projectId}/neuro-answers?promptId=${encodeURIComponent(promptId)}`, {
      signal: controller.signal,
      cache: "no-store",
    })
      .then(async (response) => {
        const body = (await response.json().catch(() => ({}))) as { answers?: NeuroAnswer[]; error?: string };
        if (!response.ok) throw new Error(body.error ?? `HTTP ${response.status}`);
        setAnswers(body.answers ?? []);
      })
      .catch((reason: unknown) => {
        if ((reason as { name?: string })?.name === "AbortError") return;
        setError(reason instanceof Error ? reason.message : String(reason));
      })
      .finally(() => setLoading(false));
    return () => controller.abort();
  }, [projectId, promptId]);

  const selectedSet = useMemo(() => {
    const setId = promptOptions.find((prompt) => prompt.id === promptId)?.setId;
    return sets.find((set) => set.id === setId) ?? null;
  }, [promptOptions, promptId, sets]);

  const terms: HighlightTerm[] = useMemo(() => {
    const list: HighlightTerm[] = [];
    const push = (text: string | null | undefined, tone: HighlightTerm["tone"]) => {
      const clean = text?.trim();
      if (clean && clean.length >= 2) list.push({ text: clean, tone });
    };
    push(selectedSet?.brand, "brand");
    push(selectedSet?.domain, "brand");
    for (const competitor of selectedSet?.competitors ?? []) push(competitor, "competitor");
    for (const answer of answers) {
      for (const name of Object.keys(answer.brandMentions ?? {})) push(name, "brand");
      for (const name of Object.keys(answer.competitorMentions ?? {})) push(name, "competitor");
    }
    return list;
  }, [answers, selectedSet]);

  if (promptOptions.length === 0) {
    return (
      <section className="mt-6 rounded-xl border border-border bg-card p-4">
        <h2 className="font-medium text-foreground">Ответы ИИ</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          Промптов пока нет — создайте набор промптов ниже, чтобы смотреть полные ответы движков.
        </p>
      </section>
    );
  }

  return (
    <section className="mt-6" aria-labelledby="neuro-answers-title">
      <h2 id="neuro-answers-title" className="font-medium text-foreground">Ответы ИИ</h2>
      <p className="mt-1 text-sm text-muted-foreground">
        Полные тексты последних успешных ответов по промпту, по карточке на движок.
        Бренд подсвечен, источники показаны с позициями.
      </p>

      <label className="mt-3 block text-xs text-muted-foreground">
        Промпт
        <select className={`${selectClass} w-full max-w-xl`} value={promptId} onChange={(event) => setPromptId(event.target.value)}>
          {sets.map((set) => (
            <optgroup key={set.id} label={set.name}>
              {set.prompts.map((prompt) => (
                <option key={prompt.id} value={prompt.id}>{prompt.text}</option>
              ))}
            </optgroup>
          ))}
        </select>
      </label>

      {error && <p className="mt-3 text-sm text-danger">Ответы недоступны: {error}</p>}
      {loading && <p className="mt-3 text-sm text-muted-foreground">Загружаю ответы…</p>}
      {!loading && !error && answers.length === 0 && (
        <p className="mt-3 text-sm text-muted-foreground">
          Успешных ответов по этому промпту нет — запустите нейро-проверку.
        </p>
      )}

      <div className="mt-3 grid gap-4 xl:grid-cols-2">
        {answers.map((answer) => {
          const segments = splitHighlights(answer.answerText ?? "", terms);
          return (
            <article key={answer.engine} className="rounded-xl border border-border bg-card p-4">
              <header className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="text-sm font-semibold text-foreground">{engineLabel(answer.engine)}</h3>
                <span className="text-xs text-muted-foreground">
                  {new Date(answer.checkedAt).toLocaleDateString("ru-RU")}
                </span>
              </header>
              <div className="mt-2 flex flex-wrap gap-1.5 text-[11px]">
                <span className="rounded-md bg-muted px-1.5 py-0.5 text-muted-foreground">
                  {QUALITY_LABELS[answer.citationQuality] ?? answer.citationQuality}
                </span>
                <span className={answer.siteCited ? "rounded-md bg-success/10 px-1.5 py-0.5 text-success" : "rounded-md bg-muted px-1.5 py-0.5 text-muted-foreground"}>
                  {answer.siteCited
                    ? `Сайт цитируется${answer.siteSourcePosition ? ` · #${answer.siteSourcePosition}` : ""}`
                    : "Сайт не цитируется"}
                </span>
                <span className="rounded-md bg-muted px-1.5 py-0.5 text-muted-foreground">
                  {answer.sentiment ? SENTIMENT_LABELS[answer.sentiment] ?? answer.sentiment : "тональность н/д"}
                  {answer.sentimentScore !== null ? ` · ${answer.sentimentScore}` : ""}
                </span>
              </div>

              {answer.answerText ? (
                <div className="mt-3 max-h-96 overflow-y-auto whitespace-pre-wrap break-words text-sm text-foreground">
                  {segments.map((segment, index) =>
                    segment.tone === null ? (
                      <span key={index}>{segment.text}</span>
                    ) : (
                      <mark
                        key={index}
                        className={
                          segment.tone === "brand"
                            ? "rounded bg-success/15 px-0.5 text-foreground"
                            : "rounded bg-warning/15 px-0.5 text-foreground"
                        }
                      >
                        {segment.text}
                      </mark>
                    ),
                  )}
                </div>
              ) : (
                <p className="mt-3 text-sm text-muted-foreground">Текст ответа не сохранён.</p>
              )}

              {answer.sources.length > 0 && (
                <details className="mt-3 text-xs">
                  <summary className="cursor-pointer text-muted-foreground">
                    Источники · {answer.sources.length}
                  </summary>
                  <ol className="mt-2 space-y-1">
                    {answer.sources.slice(0, 15).map((source) => (
                      <li key={`${source.position}-${source.url}`} className="flex gap-2">
                        <span className="w-5 shrink-0 text-right tabular-nums text-muted-foreground">{source.position}.</span>
                        <a
                          href={source.url}
                          target="_blank"
                          rel="noreferrer noopener"
                          className="break-all text-info hover:underline"
                        >
                          {shortUrl(source.url)}
                        </a>
                      </li>
                    ))}
                  </ol>
                  {answer.sources.length > 15 && (
                    <p className="mt-1 text-muted-foreground">ещё {answer.sources.length - 15}…</p>
                  )}
                </details>
              )}
            </article>
          );
        })}
      </div>
    </section>
  );
}
