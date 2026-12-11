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
  "rounded-md bg-emerald-600 px-3 py-2 text-sm text-white hover:bg-emerald-500 disabled:opacity-50";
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

export default function NeuroPromptSets({
  projectId,
  initialSets,
  projectDomain,
}: {
  projectId: string;
  initialSets: NeuroSetView[];
  projectDomain: string;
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
                      <button
                        type="button"
                        className={`${secondaryClass} mt-2`}
                        disabled={saving || linesToPrompts(addPrompts[set.id] ?? "").length === 0}
                        onClick={() => addPromptsTo(set.id)}
                      >
                        Добавить промпты
                      </button>
                    </div>

                    <div>
                      <h3 className="text-sm font-medium text-foreground/90">
                        Промпты ({set.prompts.length})
                        {set.prompts.length >= 1000 && " — показаны первые 1000"}
                      </h3>
                      {set.prompts.length === 0 ? (
                        <p className="mt-2 text-sm text-muted-foreground">Промптов нет — добавьте выше.</p>
                      ) : (
                        <ul className="mt-2 max-h-96 space-y-1 overflow-y-auto rounded-lg border border-border p-2">
                          {set.prompts.map((prompt) => (
                            <li key={prompt.id} className="group flex items-start gap-2 rounded px-1 py-0.5 hover:bg-muted">
                              <span className="flex-1 text-sm text-foreground/90">{prompt.text}</span>
                              {prompt.intentName && (
                                <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                                  {prompt.intentName}
                                </span>
                              )}
                              <button
                                type="button"
                                className="shrink-0 text-xs text-danger opacity-0 hover:underline group-hover:opacity-100"
                                disabled={saving}
                                onClick={() => removePrompt(set.id, prompt.id)}
                                aria-label={`Удалить промпт: ${prompt.text}`}
                              >
                                ✕
                              </button>
                            </li>
                          ))}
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
