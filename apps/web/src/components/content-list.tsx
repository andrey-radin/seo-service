"use client";

import Link from "next/link";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import {
  CONTENT_STATUS_GUIDANCE,
  CONTENT_STATUS_LABELS,
  contentStatusClass,
  formatDate,
  type ContentDetailView,
  type ContentItemView,
} from "@/lib/content-view";
import { Card } from "@/components/ui/card";

interface SourceDraft {
  id: string;
  url: string;
  title: string;
  excerpt: string;
}

type ContentAction = "plan" | "produce" | "refresh";

const inputClass = "mt-1 w-full rounded-lg border border-border px-3 py-2 disabled:bg-muted";
const primaryClass = "rounded-md bg-emerald-600 px-3 py-2 text-sm text-white hover:bg-emerald-500 disabled:opacity-50";
const secondaryClass = "rounded-lg border border-border px-3 py-2 text-sm text-foreground/80 hover:bg-muted disabled:opacity-50";
const REFRESHABLE_STATUSES = ["published", "rolled_back", "blocked", "rejected", "failed"];
const PRODUCIBLE_STATUSES = ["planned", "reserved"];

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function savedPlan(detail: ContentDetailView, item: ContentItemView) {
  const preferredIds = [item.liveVersionId, item.draftVersionId].filter((id): id is string => Boolean(id));
  const ordered = [
    ...preferredIds.map((id) => detail.versions.find((version) => version.id === id)),
    ...detail.versions.filter((version) => version.stage === "plan"),
  ].filter((version): version is ContentDetailView["versions"][number] => Boolean(version));
  for (const version of ordered) {
    const content = asRecord(version.content);
    if (typeof content?.brand === "string" && typeof content.topic === "string") {
      const sources = Array.isArray(content.sources)
        ? content.sources.flatMap((source, index) => {
          const record = asRecord(source);
          return record && typeof record.url === "string" && typeof record.title === "string" && typeof record.excerpt === "string"
            ? [{ id: `saved-source-${index}`, url: record.url, title: record.title, excerpt: record.excerpt }]
            : [];
        })
        : [];
      return { brand: content.brand, topic: content.topic, sources };
    }
  }
  const article = asRecord(ordered[0]?.content);
  return {
    brand: "",
    topic: typeof article?.title === "string" ? article.title : "",
    sources: [] as SourceDraft[],
  };
}

export default function ContentList({ projectId, initialItems }: {
  projectId: string;
  initialItems: ContentItemView[];
}) {
  const router = useRouter();
  const [items, setItems] = useState(initialItems);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [runId, setRunId] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [action, setAction] = useState<ContentAction>("produce");
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [brand, setBrand] = useState("");
  const [topic, setTopic] = useState("");
  const [slug, setSlug] = useState("");
  const [primaryUrl, setPrimaryUrl] = useState("");
  const [sources, setSources] = useState<SourceDraft[]>([]);
  const [refreshVersionId, setRefreshVersionId] = useState("");
  const [refreshVersions, setRefreshVersions] = useState<ContentDetailView["versions"]>([]);
  const [refreshReason, setRefreshReason] = useState("");

  useEffect(() => {
    setItems(initialItems);
  }, [initialItems]);

  async function refresh() {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(`/api/projects/${projectId}/content`, { cache: "no-store" });
      const data = await response.json() as { items?: ContentItemView[]; error?: string };
      if (!response.ok) throw new Error(data.error ?? "Не удалось обновить список");
      setItems(data.items ?? []);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Ошибка сети");
    } finally {
      setLoading(false);
    }
  }

  function resetForm() {
    setShowForm(false);
    setAction("produce");
    setEditingItemId(null);
    setBrand("");
    setTopic("");
    setSlug("");
    setPrimaryUrl("");
    setSources([]);
    setRefreshVersionId("");
    setRefreshVersions([]);
    setRefreshReason("");
  }

  function startNew() {
    resetForm();
    setShowForm(true);
  }

  async function openExisting(item: ContentItemView, nextAction: "produce" | "refresh") {
    setPreparing(true);
    setError(null);
    setRunId(null);
    try {
      const response = await fetch(`/api/projects/${projectId}/content/${item.id}`, { cache: "no-store" });
      const detail = await response.json() as ContentDetailView & { error?: string };
      if (!response.ok) throw new Error(detail.error ?? "Не удалось загрузить версии статьи");
      const plan = savedPlan(detail, item);
      setAction(nextAction);
      setEditingItemId(item.id);
      setBrand(plan.brand);
      setTopic(plan.topic);
      setSlug(item.slug);
      setPrimaryUrl(item.primaryUrl ?? "");
      setSources(plan.sources);
      setRefreshVersions(detail.versions);
      const preferred = detail.versions.find((version) => version.id === item.liveVersionId && version.stage === "fact_checked")
        ?? detail.versions.find((version) => version.id === item.draftVersionId && version.stage === "fact_checked")
        ?? detail.versions.find((version) => version.stage === "fact_checked")
        ?? detail.versions[0];
      setRefreshVersionId(preferred?.id ?? "");
      setRefreshReason("");
      setShowForm(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Ошибка сети");
    } finally {
      setPreparing(false);
    }
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    setRunId(null);
    try {
      const response = await fetch(`/api/projects/${projectId}/content`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          ...(editingItemId ? { contentId: editingItemId } : {}),
          brand,
          topic,
          slug,
          ...(primaryUrl ? { primaryUrl } : {}),
          ...(action === "refresh" ? { refreshFromVersionId: refreshVersionId, refreshReason } : {}),
          sources: sources.filter((source) => source.url && source.title && source.excerpt).map((source, index) => ({
            ...source,
            id: `source-${index + 1}`,
          })),
        }),
      });
      const data = await response.json() as { runId?: string; error?: string; issues?: string[] };
      if (!response.ok) throw new Error([data.error, ...(data.issues ?? [])].filter(Boolean).join(". "));
      setRunId(data.runId ?? null);
      resetForm();
      router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Ошибка сети");
    } finally {
      setSaving(false);
    }
  }

  const formTitle = action === "refresh"
    ? "Обновление существующей статьи"
    : editingItemId
      ? "Производство из сохранённого плана"
      : action === "plan" ? "Сохранить только план статьи" : "Новая статья";
  const submitLabel = action === "plan" ? "Поставить план в очередь" : action === "refresh" ? "Поставить refresh в очередь" : "Запустить производство";

  return (
    <div className="mt-5 space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={primaryClass} onClick={startNew} disabled={preparing}>
          Новая статья
        </button>
        <button type="button" className={secondaryClass} onClick={() => void refresh()} disabled={loading}>
          {loading ? "Обновление…" : "Обновить статусы"}
        </button>
      </div>
      <p className="text-xs text-muted-foreground">
        План, производство и refresh ставятся в очередь через общий run API. Production останавливается перед ручным ревью; релиз выполняется отдельно.
      </p>
      {error && <p role="alert" className="rounded-md bg-danger/10 px-3 py-2 text-sm text-danger">{error}</p>}
      {runId && (
        <p role="status" className="rounded-md bg-success/10 px-3 py-2 text-sm text-success">
          Запуск поставлен в очередь. <Link href={`/runs/${runId}` as Route} className="font-medium underline">Открыть запуск</Link>
        </p>
      )}
      {showForm && (
        <form onSubmit={submit} className="grid gap-4 rounded-lg border border-border bg-card p-4 md:grid-cols-2">
          <div className="md:col-span-2">
            <h2 className="font-medium text-foreground">{formTitle}</h2>
            {action === "plan" && <p className="mt-1 text-xs text-warning">Будет сохранена только plan-версия. Производство нужно запустить отдельно после завершения плана.</p>}
            {action === "refresh" && <p className="mt-1 text-xs text-muted-foreground">Refresh создаёт новую candidate-версию с точной lineage; текущая live-версия сохраняется до успешного релиза.</p>}
          </div>
          {!editingItemId && (
            <div>
              <label htmlFor="content-action" className="text-sm font-medium text-foreground/80">Действие</label>
              <select id="content-action" className={inputClass} value={action} onChange={(event) => setAction(event.target.value as ContentAction)}>
                <option value="produce">Произвести статью полностью</option>
                <option value="plan">Сохранить только план</option>
              </select>
            </div>
          )}
          <div>
            <label htmlFor="content-brand" className="text-sm font-medium text-foreground/80">Бренд</label>
            <input id="content-brand" className={inputClass} value={brand} onChange={(event) => setBrand(event.target.value)} required maxLength={200} />
          </div>
          <div>
            <label htmlFor="content-topic" className="text-sm font-medium text-foreground/80">Тема</label>
            <input id="content-topic" className={inputClass} value={topic} onChange={(event) => setTopic(event.target.value)} required minLength={3} maxLength={300} />
          </div>
          <div>
            <label htmlFor="content-slug" className="text-sm font-medium text-foreground/80">Slug</label>
            <input id="content-slug" className={inputClass} value={slug} onChange={(event) => setSlug(event.target.value)} required pattern="[a-z0-9]+(?:-[a-z0-9]+)*" placeholder="seo-prodvizhenie" readOnly={editingItemId !== null} />
          </div>
          <div>
            <label htmlFor="content-url" className="text-sm font-medium text-foreground/80">Основной URL (необязательно)</label>
            <input id="content-url" type="url" className={inputClass} value={primaryUrl} onChange={(event) => setPrimaryUrl(event.target.value)} placeholder="https://example.ru/article" readOnly={editingItemId !== null} />
          </div>
          {action === "refresh" && (
            <>
              <div>
                <label htmlFor="refresh-version" className="text-sm font-medium text-foreground/80">Точная исходная версия</label>
                <select id="refresh-version" className={inputClass} required value={refreshVersionId} onChange={(event) => setRefreshVersionId(event.target.value)}>
                  <option value="">— выберите версию —</option>
                  {refreshVersions.map((version) => <option key={version.id} value={version.id}>Версия {version.versionNo} · {version.stage}{version.id === itemLiveLabel(editingItemId, items) ? " · live" : ""}</option>)}
                </select>
              </div>
              <div>
                <label htmlFor="refresh-reason" className="text-sm font-medium text-foreground/80">Причина обновления</label>
                <input id="refresh-reason" className={inputClass} required maxLength={2000} value={refreshReason} onChange={(event) => setRefreshReason(event.target.value)} placeholder="Например: устаревшие данные или новый SERP" />
              </div>
            </>
          )}
          <div className="md:col-span-2">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-medium text-foreground/80">Исходные источники</h3>
              <button type="button" className="text-sm text-success hover:underline" onClick={() => setSources((current) => [...current, { id: crypto.randomUUID(), url: "", title: "", excerpt: "" }])}>Добавить источник</button>
            </div>
            {sources.length === 0 && <p className="mt-1 text-xs text-muted-foreground">Можно начать без источников; факты без подтверждения не пройдут gate.</p>}
            {sources.map((source, index) => (
              <fieldset key={source.id} className="mt-3 grid gap-3 rounded-lg border border-border p-3 md:grid-cols-3">
                <legend className="px-1 text-xs text-muted-foreground">Источник {index + 1}</legend>
                <div>
                  <label htmlFor={`source-url-${index}`} className="text-xs text-muted-foreground">URL</label>
                  <input id={`source-url-${index}`} type="url" className={inputClass} value={source.url} onChange={(event) => setSources((current) => current.map((item, i) => i === index ? { ...item, url: event.target.value } : item))} />
                </div>
                <div>
                  <label htmlFor={`source-title-${index}`} className="text-xs text-muted-foreground">Название</label>
                  <input id={`source-title-${index}`} className={inputClass} value={source.title} onChange={(event) => setSources((current) => current.map((item, i) => i === index ? { ...item, title: event.target.value } : item))} />
                </div>
                <div>
                  <label htmlFor={`source-excerpt-${index}`} className="text-xs text-muted-foreground">Цитата / факт</label>
                  <input id={`source-excerpt-${index}`} className={inputClass} value={source.excerpt} onChange={(event) => setSources((current) => current.map((item, i) => i === index ? { ...item, excerpt: event.target.value } : item))} />
                </div>
                <button type="button" className="text-left text-xs text-danger hover:underline" onClick={() => setSources((current) => current.filter((_, i) => i !== index))}>Удалить источник</button>
              </fieldset>
            ))}
          </div>
          <div className="flex gap-2 md:col-span-2">
            <button type="submit" className={primaryClass} disabled={saving || (action === "refresh" && !refreshVersionId)}>{saving ? "Постановка…" : submitLabel}</button>
            <button type="button" className={secondaryClass} onClick={resetForm} disabled={saving}>Отмена</button>
          </div>
        </form>
      )}
      {items.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border bg-card p-6 text-sm text-muted-foreground">Статей пока нет. Создайте первую — после worker она появится здесь.</div>
      ) : (
        <Card className="overflow-x-auto rounded-lg border border-border bg-card">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-border text-xs text-muted-foreground"><tr><th className="px-4 py-3">Статья</th><th className="px-4 py-3">Статус</th><th className="px-4 py-3">Обновлена</th><th className="px-4 py-3">Версия</th><th className="px-4 py-3">Действия</th></tr></thead>
            <tbody className="divide-y divide-border">
              {items.map((item) => (
                <tr key={item.id}>
                  <td className="px-4 py-3">
                    <Link href={`/projects/${projectId}/content/${item.id}` as Route} className="font-medium text-foreground hover:text-success">{item.title ?? item.slug}</Link>
                    {item.title && <div className="text-xs text-muted-foreground">{item.slug}</div>}
                    {item.geoScore !== null && (
                      <span
                        title="Оценка цитируемости для ИИ (0–100): структура, FAQ, списки, источники, свежесть"
                        className={`mt-1 inline-block rounded px-1.5 py-0.5 text-[11px] font-medium ${
                          item.geoScore >= 75
                            ? "bg-success/10 text-success"
                            : item.geoScore >= 50
                              ? "bg-warning/10 text-warning"
                              : "bg-danger/10 text-danger"
                        }`}
                      >
                        ИИ-цитируемость {item.geoScore}
                      </span>
                    )}
                    {item.primaryUrl && <div className="max-w-sm truncate text-xs text-muted-foreground">{item.primaryUrl}</div>}
                  </td>
                  <td className="max-w-xs px-4 py-3"><span className={`rounded-full px-2 py-1 text-xs ${contentStatusClass(item.status)}`}>{CONTENT_STATUS_LABELS[item.status] ?? item.status}</span><p className="mt-1 text-xs text-muted-foreground">{CONTENT_STATUS_GUIDANCE[item.status] ?? "Состояние требует проверки."}</p></td>
                  <td className="px-4 py-3 text-xs text-muted-foreground">{formatDate(item.updatedAt)}</td>
                  <td className="px-4 py-3 font-mono text-xs text-muted-foreground">{item.draftVersionId?.slice(0, 8) ?? "—"}</td>
                  <td className="px-4 py-3">
                    <div className="flex flex-wrap gap-2">
                      {PRODUCIBLE_STATUSES.includes(item.status) && <button type="button" className={secondaryClass} disabled={preparing || saving} onClick={() => void openExisting(item, "produce")}>Произвести</button>}
                      {REFRESHABLE_STATUSES.includes(item.status) && <button type="button" className={secondaryClass} disabled={preparing || saving} onClick={() => void openExisting(item, "refresh")}>Обновить</button>}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </div>
  );
}

function itemLiveLabel(itemId: string | null, items: ContentItemView[]) {
  if (!itemId) return null;
  return items.find((item) => item.id === itemId)?.liveVersionId ?? null;
}
