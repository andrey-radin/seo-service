"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { useFeedback } from "@/components/ui/feedback";

/**
 * Управление наборами GEO-промптов (нейро-видимость):
 * просмотр, добавление/удаление промптов, правка метаданных, создание и удаление наборов.
 * Именно эти тексты уходят в ИИ-движки при проверках neuro_check/neuro_monitoring.
 */

export interface NeuroPromptView {
  id: string;
  text: string;
  intentName: string | null;
  variations: string[];
  intentTag: string | null;
  priority: number;
  status: string;
}

export interface NeuroSetView {
  id: string;
  name: string;
  brand: string;
  domain: string;
  competitors: string[];
  region: string | null;
  language: string;
  prompts: NeuroPromptView[];
}

const inputClass = "mt-1 w-full rounded-lg border border-border px-3 py-2 text-sm";
const labelClass = "block text-sm text-foreground/80";
const primaryClass =
  "rounded-md bg-foreground px-3 py-2 text-sm text-background hover:opacity-90 disabled:opacity-50";
const secondaryClass =
  "rounded-lg border border-border px-3 py-2 text-sm text-foreground/80 hover:bg-muted disabled:opacity-50";
const dangerClass =
  "rounded-md border border-danger/30 px-3 py-1.5 text-xs text-danger hover:bg-danger/10 disabled:opacity-50";

function linesToPrompts(text: string): { text: string }[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length >= 2)
    .slice(0, 500)
    .map((line) => ({ text: line }));
}

/** Первое поле строки импорта: CSV с кавычками или plain-текст по строке. */
function importedLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !/^text(,|;|$)/i.test(line))
    .map((line) => {
      if (!line.startsWith('"')) return line.split(/[,;]/)[0]!.trim();
      const end = line.indexOf('"', 1);
      return line.slice(1, end >= 0 ? end : undefined).replaceAll('""', '"').trim();
    })
    .filter((line) => line.length >= 2);
}

function download(name: string, content: string, type: string): void {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

function csvEscape(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

interface IdeaRow {
  text: string;
  intent: string;
  basePhrase: string;
  leader: string;
  frequency: number | null;
}

export default function NeuroPromptSets({
  projectId,
  initialSets,
  projectDomain,
  keywordSets,
}: {
  projectId: string;
  initialSets: NeuroSetView[];
  projectDomain: string;
  keywordSets: Array<{ id: string; name: string }>;
}) {
  const router = useRouter();
  const feedback = useFeedback();
  const sets = initialSets;
  const [expanded, setExpanded] = useState<string | null>(initialSets[0]?.id ?? null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Форма создания
  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [newBrand, setNewBrand] = useState("");
  const [newDomain, setNewDomain] = useState(projectDomain);
  const [newCompetitors, setNewCompetitors] = useState("");
  const [newPrompts, setNewPrompts] = useState("");

  // По каждому набору — локальные поля правки
  const [metaEdit, setMetaEdit] = useState<Record<string, { name: string; brand: string; competitors: string; region: string }>>({});
  const [addPrompts, setAddPrompts] = useState<Record<string, string>>({});
  const [promptEdit, setPromptEdit] = useState<Record<string, { text: string; intentName: string; variations: string; priority: string }>>({});

  // Prompt discovery из семантики: превью перед добавлением в набор.
  const [ideasSetId, setIdeasSetId] = useState(keywordSets[0]?.id ?? "");
  const [ideas, setIdeas] = useState<IdeaRow[]>([]);
  const [ideasSelected, setIdeasSelected] = useState<Set<string>>(new Set());
  const [ideasTarget, setIdeasTarget] = useState(initialSets[0]?.id ?? "");
  const [ideasLoading, setIdeasLoading] = useState(false);

  async function api(path: string, init?: RequestInit) {
    const response = await fetch(path, {
      headers: { "Content-Type": "application/json" },
      ...init,
    });
    const data = (await response.json().catch(() => ({}))) as Record<string, unknown> & {
      set?: NeuroSetView;
      sets?: NeuroSetView[];
      error?: string;
      issues?: unknown;
    };
    return { ok: response.ok, status: response.status, data };
  }

  function fail(data: Record<string, unknown>): string {
    if (Array.isArray(data.issues)) return data.issues.map(String).join("; ");
    return String(data.error ?? "Ошибка запроса");
  }

  async function createSet(): Promise<void> {
    setSaving(true);
    setError(null);
    const { ok, data } = await api(`/api/projects/${projectId}/neuro-sets`, {
      method: "POST",
      body: JSON.stringify({
        name: newName.trim(),
        brand: newBrand.trim(),
        domain: newDomain.trim() || undefined,
        competitors: newCompetitors
          .split("\n")
          .map((line) => line.trim())
          .filter(Boolean),
        prompts: linesToPrompts(newPrompts),
      }),
    });
    setSaving(false);
    if (!ok) {
      setError(fail(data));
      return;
    }
    feedback.toast(`Набор «${newName.trim()}» создан`, "success");
    setCreateOpen(false);
    setNewName("");
    setNewBrand("");
    setNewPrompts("");
    setNewCompetitors("");
    router.refresh();
  }

  async function patchSet(setId: string, body: Record<string, unknown>): Promise<boolean> {
    setSaving(true);
    setError(null);
    const { ok, data } = await api(`/api/projects/${projectId}/neuro-sets/${setId}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    });
    setSaving(false);
    if (!ok) {
      setError(fail(data));
      return false;
    }
    feedback.toast("Сохранено", "success");
    router.refresh();
    return true;
  }

  async function saveMeta(set: NeuroSetView): Promise<void> {
    const meta = metaEdit[set.id];
    if (!meta) return;
    await patchSet(set.id, {
      name: meta.name.trim() || set.name,
      brand: meta.brand.trim() || set.brand,
      competitors: meta.competitors
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean),
      region: meta.region.trim() || null,
    });
  }

  async function addPromptsTo(setId: string): Promise<void> {
    const text = addPrompts[setId] ?? "";
    const prompts = linesToPrompts(text);
    if (prompts.length === 0) return;
    const ok = await patchSet(setId, { promptsToAdd: prompts });
    if (ok) setAddPrompts((prev) => ({ ...prev, [setId]: "" }));
  }

  async function loadIdeas(): Promise<void> {
    if (!ideasSetId) return;
    setIdeasLoading(true);
    setError(null);
    try {
      const response = await fetch(
        `/api/projects/${projectId}/prompt-ideas?keywordSetId=${encodeURIComponent(ideasSetId)}`,
        { cache: "no-store" },
      );
      const data = (await response.json().catch(() => ({}))) as {
        clusters?: Array<{
          leaderPhrase?: string;
          frequency?: number | null;
          prompts?: Array<{ text?: string; intent?: string; basePhrase?: string }>;
        }>;
        error?: string;
      };
      if (!response.ok) {
        setError(data.error ?? "Не удалось предложить промпты");
        return;
      }
      // Один и тот же текст может родиться в разных кластерах: в списке он один.
      const seen = new Set<string>();
      const rows: IdeaRow[] = (data.clusters ?? []).flatMap((cluster) =>
        (cluster.prompts ?? [])
          .filter((prompt): prompt is { text: string; intent?: string; basePhrase?: string } =>
            typeof prompt.text === "string" && prompt.text.length > 0)
          .filter((prompt) => {
            if (seen.has(prompt.text)) return false;
            seen.add(prompt.text);
            return true;
          })
          .map((prompt) => ({
            text: prompt.text,
            intent: prompt.intent ?? "neutral",
            basePhrase: prompt.basePhrase ?? "",
            leader: cluster.leaderPhrase ?? "",
            frequency: cluster.frequency ?? null,
          })),
      );
      setIdeas(rows);
      setIdeasSelected(new Set(rows.slice(0, 20).map((row) => row.text)));
      if (rows.length === 0) setError("По этому набору фраз промпты не построены: проверьте частотность и фразы");
    } catch {
      setError("Ошибка сети");
    } finally {
      setIdeasLoading(false);
    }
  }

  async function addIdeas(): Promise<void> {
    const target = sets.find((set) => set.id === ideasTarget);
    const texts = [...ideasSelected];
    if (!target || texts.length === 0) return;
    const ok = await patchSet(target.id, { promptsToAdd: texts.map((text) => ({ text })) });
    if (ok) {
      setIdeas([]);
      setIdeasSelected(new Set());
    }
  }

  async function togglePromptStatus(setId: string, prompt: NeuroPromptView): Promise<void> {
    await patchSet(setId, {
      promptUpdates: [{
        id: prompt.id,
        status: prompt.status === "paused" ? "active" : "paused",
      }],
    });
  }

  function startPromptEdit(prompt: NeuroPromptView): void {
    setPromptEdit((prev) => ({
      ...prev,
      [prompt.id]: {
        text: prompt.text,
        intentName: prompt.intentName ?? "",
        variations: prompt.variations.join("\n"),
        priority: String(prompt.priority),
      },
    }));
  }

  async function savePromptEdit(setId: string, promptId: string): Promise<void> {
    const draft = promptEdit[promptId];
    if (!draft) return;
    const ok = await patchSet(setId, {
      promptUpdates: [{
        id: promptId,
        text: draft.text.trim(),
        intentName: draft.intentName.trim() || null,
        variations: draft.variations.split("\n").map((line) => line.trim()).filter(Boolean),
        priority: Number(draft.priority) || 0,
      }],
    });
    if (ok) {
      setPromptEdit((prev) => {
        const next = { ...prev };
        delete next[promptId];
        return next;
      });
    }
  }

  function exportSet(set: NeuroSetView, format: "txt" | "csv"): void {
    const safe = set.name.replace(/[^A-Za-zА-Яа-я0-9._-]+/g, "-");
    if (format === "txt") {
      download(`${safe}-prompts.txt`, `${set.prompts.map((prompt) => prompt.text).join("\n")}\n`, "text/plain;charset=utf-8");
      return;
    }
    const header = ["text", "intent_name", "intent_tag", "variations", "priority", "status"];
    const rows = set.prompts.map((prompt) => [
      prompt.text,
      prompt.intentName ?? "",
      prompt.intentTag ?? "",
      prompt.variations.join(" | "),
      String(prompt.priority),
      prompt.status,
    ]);
    download(
      `${safe}-prompts.csv`,
      [header, ...rows].map((row) => row.map(csvEscape).join(",")).join("\n") + "\n",
      "text/csv;charset=utf-8",
    );
  }

  async function importToSet(setId: string, file: File | null): Promise<void> {
    if (!file) return;
    const text = await file.text();
    const lines = importedLines(text);
    if (lines.length === 0) {
      setError("В файле не найдено строк промптов");
      return;
    }
    setAddPrompts((prev) => ({
      ...prev,
      [setId]: [prev[setId] ?? "", ...lines].filter(Boolean).join("\n"),
    }));
    feedback.toast(`Импортировано строк: ${lines.length} — проверьте и нажмите «Добавить промпты»`, "success");
  }

  async function removePrompt(setId: string, promptId: string): Promise<void> {
    const confirmed = await feedback.confirm({
      title: "Удалить промпт?",
      description: "История его проверок в ИИ-движках тоже будет удалена.",
      confirmLabel: "Удалить",
      tone: "danger",
    });
    if (!confirmed) return;
    await patchSet(setId, { promptIdsToRemove: [promptId] });
  }

  async function deleteSet(set: NeuroSetView): Promise<void> {
    const confirmed = await feedback.confirm({
      title: `Удалить набор «${set.name}»?`,
      description: "Все промпты, история проверок и дневные метрики набора будут удалены безвозвратно.",
      confirmLabel: "Удалить набор",
      tone: "danger",
    });
    if (!confirmed) return;
    setSaving(true);
    setError(null);
    const { ok, data } = await api(`/api/projects/${projectId}/neuro-sets/${set.id}`, {
      method: "DELETE",
    });
    setSaving(false);
    if (!ok) {
      setError(fail(data));
      return;
    }
    feedback.toast(`Набор «${set.name}» удалён`, "success");
    setExpanded(null);
    router.refresh();
  }

  function metaValues(set: NeuroSetView) {
    return (
      metaEdit[set.id] ?? {
        name: set.name,
        brand: set.brand,
        competitors: set.competitors.join("\n"),
        region: set.region ?? "",
      }
    );
  }

  return (
    <section className="rounded-lg border border-border bg-card">
      <div className="flex items-start justify-between gap-3 border-b border-border px-4 py-3">
        <div>
          <h2 className="font-medium text-foreground">GEO-промпты</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Вопросы, которые система задаёт ИИ-движкам (Яндекс, Google, ChatGPT и др.) для проверки
            упоминаний бренда. Наборы используются мониторингом нейро-видимости.
          </p>
        </div>
        <button type="button" className={secondaryClass} onClick={() => setCreateOpen((v) => !v)}>
          {createOpen ? "Скрыть форму" : "Новый набор"}
        </button>
      </div>

      {error && <p className="border-b border-danger/20 bg-danger/10 px-4 py-2 text-sm text-danger">{error}</p>}

      {createOpen && (
        <div className="border-b border-border bg-muted px-4 py-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className={labelClass}>
              Название набора
              <input className={inputClass} value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Основные запросы" />
            </label>
            <label className={labelClass}>
              Бренд
              <input className={inputClass} value={newBrand} onChange={(e) => setNewBrand(e.target.value)} placeholder="Название бренда" />
            </label>
            <label className={labelClass}>
              Домен
              <input className={inputClass} value={newDomain} onChange={(e) => setNewDomain(e.target.value)} placeholder={projectDomain} />
            </label>
            <label className={labelClass}>
              Конкуренты — по одному в строке
              <textarea className={`${inputClass} h-20`} value={newCompetitors} onChange={(e) => setNewCompetitors(e.target.value)} />
            </label>
          </div>
          <label className={`${labelClass} mt-3`}>
            Промпты — по одному в строке
            <textarea
              className={`${inputClass} h-28 font-mono text-xs`}
              value={newPrompts}
              onChange={(e) => setNewPrompts(e.target.value)}
              placeholder={"Какой котёл лучше для частного дома?\nСравни котлы Viessmann и Baxi"}
            />
          </label>
          <div className="mt-3 flex items-center gap-2">
            <button type="button" className={primaryClass} disabled={saving || !newName.trim() || !newBrand.trim()} onClick={createSet}>
              Создать набор
            </button>
            <span className="text-xs text-muted-foreground">Без промптов набор создастся пустым — промпты можно добавить позже.</span>
          </div>
        </div>
      )}

      <div className="border-b border-border px-4 py-4">
        <h3 className="text-sm font-medium text-foreground/90">Предложить промпты из семантики</h3>
        <p className="mt-0.5 text-xs text-muted-foreground">
          Детерминированные шаблоны по интенту фразы; частотность берётся из кэша Wordstat.
        </p>
        {keywordSets.length === 0 ? (
          <p className="mt-2 text-sm text-muted-foreground">
            Наборов фраз нет — сначала соберите семантику проекта.
          </p>
        ) : (
          <div className="mt-2 flex flex-wrap items-end gap-2">
            <label className={labelClass}>
              Набор фраз
              <select className={inputClass} value={ideasSetId} onChange={(event) => setIdeasSetId(event.target.value)}>
                {keywordSets.map((set) => (
                  <option key={set.id} value={set.id}>{set.name}</option>
                ))}
              </select>
            </label>
            <button type="button" className={secondaryClass} disabled={ideasLoading || !ideasSetId} onClick={() => void loadIdeas()}>
              {ideasLoading ? "Подбираю…" : "Предложить промпты"}
            </button>
          </div>
        )}

        {ideas.length > 0 && (
          <>
            <ul className="mt-3 max-h-64 space-y-1 overflow-y-auto rounded-lg border border-border p-2">
              {ideas.map((idea) => (
                <li key={idea.text} className="flex items-start gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="mt-1 size-4 shrink-0 accent-foreground"
                    checked={ideasSelected.has(idea.text)}
                    onChange={(event) =>
                      setIdeasSelected((prev) => {
                        const next = new Set(prev);
                        if (event.target.checked) next.add(idea.text);
                        else next.delete(idea.text);
                        return next;
                      })
                    }
                  />
                  <span className="flex-1 text-foreground/90">
                    {idea.text}
                    <span className="ml-2 text-[10px] text-muted-foreground">
                      {idea.intent}
                      {idea.frequency !== null ? ` · ${idea.frequency}` : " · частота н/д"}
                      {idea.leader ? ` · кластер: ${idea.leader}` : ""}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
            <div className="mt-2 flex flex-wrap items-end gap-2">
              <label className={labelClass}>
                Добавить в набор
                <select className={inputClass} value={ideasTarget} onChange={(event) => setIdeasTarget(event.target.value)}>
                  {sets.map((set) => (
                    <option key={set.id} value={set.id}>{set.name}</option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                className={primaryClass}
                disabled={saving || ideasSelected.size === 0 || !ideasTarget}
                onClick={() => void addIdeas()}
              >
                Добавить выбранные ({ideasSelected.size})
              </button>
            </div>
          </>
        )}
      </div>

      {sets.length === 0 ? (
        <p className="px-4 py-6 text-sm text-muted-foreground">
          Наборов пока нет. Создайте набор с вопросами для ИИ-движков — иначе проверки создадут
          служебный набор «ad-hoc» автоматически.
        </p>
      ) : (
        <ul className="divide-y divide-border">
          {sets.map((set) => {
            const open = expanded === set.id;
            const meta = metaValues(set);
            return (
              <li key={set.id} className="px-4 py-3">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    className="text-sm font-medium text-foreground hover:text-success"
                    onClick={() => setExpanded(open ? null : set.id)}
                    aria-expanded={open}
                  >
                    {open ? "▾" : "▸"} {set.name}
                  </button>
                  <span className="rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">
                    {set.prompts.length} промптов
                  </span>
                  <span className="text-xs text-muted-foreground">
                    бренд: {set.brand} · {set.domain}
                    {set.region ? ` · регион ${set.region}` : ""}
                  </span>
                  <span className="ml-auto flex gap-2">
                    <button type="button" className={dangerClass} disabled={saving} onClick={() => deleteSet(set)}>
                      Удалить набор
                    </button>
                  </span>
                </div>

                {open && (
                  <div className="mt-4 grid gap-4 lg:grid-cols-2">
                    <div>
                      <h3 className="text-sm font-medium text-foreground/90">Настройки набора</h3>
                      <div className="mt-2 grid gap-2 sm:grid-cols-2">
                        <label className={labelClass}>
                          Название
                          <input
                            className={inputClass}
                            value={meta.name}
                            onChange={(e) =>
                              setMetaEdit((prev) => ({ ...prev, [set.id]: { ...meta, name: e.target.value } }))
                            }
                          />
                        </label>
                        <label className={labelClass}>
                          Бренд
                          <input
                            className={inputClass}
                            value={meta.brand}
                            onChange={(e) =>
                              setMetaEdit((prev) => ({ ...prev, [set.id]: { ...meta, brand: e.target.value } }))
                            }
                          />
                        </label>
                        <label className={labelClass}>
                          Регион (код Яндекса, необязательно)
                          <input
                            className={inputClass}
                            value={meta.region}
                            onChange={(e) =>
                              setMetaEdit((prev) => ({ ...prev, [set.id]: { ...meta, region: e.target.value } }))
                            }
                          />
                        </label>
                        <label className={labelClass}>
                          Конкуренты — по одному в строке
                          <textarea
                            className={`${inputClass} h-16`}
                            value={meta.competitors}
                            onChange={(e) =>
                              setMetaEdit((prev) => ({
                                ...prev,
                                [set.id]: { ...meta, competitors: e.target.value },
                              }))
                            }
                          />
                        </label>
                      </div>
                      <button type="button" className={`${secondaryClass} mt-2`} disabled={saving} onClick={() => saveMeta(set)}>
                        Сохранить настройки
                      </button>

                      <h3 className="mt-4 text-sm font-medium text-foreground/90">Добавить промпты</h3>
                      <textarea
                        className={`${inputClass} mt-1 h-24 font-mono text-xs`}
                        value={addPrompts[set.id] ?? ""}
                        onChange={(e) => setAddPrompts((prev) => ({ ...prev, [set.id]: e.target.value }))}
                        placeholder={"Вопрос к ИИ-движку, один в строке"}
                      />
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          className={secondaryClass}
                          disabled={saving || linesToPrompts(addPrompts[set.id] ?? "").length === 0}
                          onClick={() => addPromptsTo(set.id)}
                        >
                          Добавить промпты
                        </button>
                        <label className={`${secondaryClass} cursor-pointer`}>
                          Импорт TXT/CSV
                          <input
                            type="file"
                            accept=".txt,.csv,text/plain,text/csv"
                            className="hidden"
                            onChange={(event) => void importToSet(set.id, event.target.files?.[0] ?? null)}
                          />
                        </label>
                      </div>
                    </div>

                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-sm font-medium text-foreground/90">
                          Промпты ({set.prompts.length})
                          {set.prompts.length >= 1000 && " — показаны первые 1000"}
                        </h3>
                        {set.prompts.length > 0 && (
                          <span className="ml-auto flex gap-2">
                            <button type="button" className="text-xs text-muted-foreground hover:underline" onClick={() => exportSet(set, "txt")}>
                              Экспорт TXT
                            </button>
                            <button type="button" className="text-xs text-muted-foreground hover:underline" onClick={() => exportSet(set, "csv")}>
                              Экспорт CSV
                            </button>
                          </span>
                        )}
                      </div>
                      {set.prompts.length === 0 ? (
                        <p className="mt-2 text-sm text-muted-foreground">Промптов нет — добавьте выше.</p>
                      ) : (
                        <ul className="mt-2 max-h-96 space-y-1 overflow-y-auto rounded-lg border border-border p-2">
                          {set.prompts.map((prompt) => {
                            const draft = promptEdit[prompt.id];
                            return (
                              <li key={prompt.id} className="group rounded px-1 py-1 hover:bg-muted">
                                <div className="flex items-start gap-2">
                                  <span className={`flex-1 text-sm ${prompt.status === "paused" ? "text-muted-foreground line-through" : "text-foreground/90"}`}>
                                    {prompt.text}
                                  </span>
                                  {prompt.status === "paused" && (
                                    <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">пауза</span>
                                  )}
                                  {prompt.intentName && (
                                    <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                                      {prompt.intentName}
                                    </span>
                                  )}
                                  <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground tabular-nums">#{prompt.priority}</span>
                                  <button
                                    type="button"
                                    className="shrink-0 text-xs text-muted-foreground opacity-0 hover:underline group-hover:opacity-100"
                                    disabled={saving}
                                    onClick={() => void togglePromptStatus(set.id, prompt)}
                                    aria-label={prompt.status === "paused" ? `Возобновить промпт: ${prompt.text}` : `Поставить на паузу: ${prompt.text}`}
                                  >
                                    {prompt.status === "paused" ? "▶" : "⏸"}
                                  </button>
                                  <button
                                    type="button"
                                    className="shrink-0 text-xs text-muted-foreground opacity-0 hover:underline group-hover:opacity-100"
                                    disabled={saving}
                                    onClick={() => (draft ? setPromptEdit((prev) => { const next = { ...prev }; delete next[prompt.id]; return next; }) : startPromptEdit(prompt))}
                                  >
                                    {draft ? "Отмена" : "Изменить"}
                                  </button>
                                  <button
                                    type="button"
                                    className="shrink-0 text-xs text-danger opacity-0 hover:underline group-hover:opacity-100"
                                    disabled={saving}
                                    onClick={() => removePrompt(set.id, prompt.id)}
                                    aria-label={`Удалить промпт: ${prompt.text}`}
                                  >
                                    ✕
                                  </button>
                                </div>
                                {draft && (
                                  <div className="mt-2 space-y-1.5 rounded-md border border-border bg-card p-2">
                                    <input
                                      className={inputClass}
                                      value={draft.text}
                                      onChange={(event) => setPromptEdit((prev) => ({ ...prev, [prompt.id]: { ...draft, text: event.target.value } }))}
                                      aria-label="Текст промпта"
                                    />
                                    <div className="flex flex-wrap gap-2">
                                      <input
                                        className={`${inputClass} flex-1`}
                                        value={draft.intentName}
                                        placeholder="Интент"
                                        onChange={(event) => setPromptEdit((prev) => ({ ...prev, [prompt.id]: { ...draft, intentName: event.target.value } }))}
                                        aria-label="Интент"
                                      />
                                      <input
                                        className={`${inputClass} w-24`}
                                        type="number"
                                        min={0}
                                        value={draft.priority}
                                        onChange={(event) => setPromptEdit((prev) => ({ ...prev, [prompt.id]: { ...draft, priority: event.target.value } }))}
                                        aria-label="Приоритет"
                                      />
                                    </div>
                                    <textarea
                                      className={`${inputClass} h-16 font-mono text-xs`}
                                      value={draft.variations}
                                      placeholder="Вариации формулировки — по одной в строке"
                                      onChange={(event) => setPromptEdit((prev) => ({ ...prev, [prompt.id]: { ...draft, variations: event.target.value } }))}
                                    />
                                    <button type="button" className={primaryClass} disabled={saving} onClick={() => void savePromptEdit(set.id, prompt.id)}>
                                      Сохранить промпт
                                    </button>
                                  </div>
                                )}
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
