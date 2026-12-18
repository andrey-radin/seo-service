"use client";

import Link from "next/link";
import type { Route } from "next";
import { useCallback, useEffect, useState } from "react";
import { formatMskDateTime } from "@/lib/datetime";

interface NotificationItem {
  id: string;
  kind: string;
  severity: string;
  titleRu: string;
  bodyRu: string;
  actionRequired: boolean;
  readAt: string | null;
  createdAt: string;
  projectId: string | null;
  entityType: string | null;
  entityId: string | null;
}

/** Куда ведёт уведомление: сущность, к которой оно относится. */
function notificationHref(item: NotificationItem): string | null {
  if (!item.entityId) return null;
  switch (item.entityType) {
    case "run":
      return `/runs/${item.entityId}`;
    case "report":
      return item.projectId ? `/projects/${item.projectId}/results` : null;
    case "publication":
      return item.projectId ? `/projects/${item.projectId}/content` : null;
    case "job":
      return "/admin/queue";
    case "llm_model":
      return "/admin/llm";
    default:
      return null;
  }
}

/** Центр уведомлений: лента + live-дополнение по SSE (§24). */
export default function NotificationsPanel() {
  const [items, setItems] = useState<NotificationItem[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [readFailed, setReadFailed] = useState(false);
  const [connected, setConnected] = useState(false);

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/notifications");
      if (!response.ok) throw new Error();
      const data = (await response.json()) as { items: NotificationItem[] };
      if (!Array.isArray(data.items)) throw new Error();
      setItems(data.items);
      setLoadFailed(false);
    } catch {
      setLoadFailed(true);
    }
  }, []);

  useEffect(() => {
    void load();

    const events = new EventSource("/api/notifications/stream");
    events.onopen = () => setConnected(true);
    events.onerror = () => setConnected(false);
    // В SSE-payload только id: полную карточку (время, ссылка) забираем из API.
    events.onmessage = () => void load();
    return () => events.close();
  }, [load]);

  async function markRead(id: string) {
    try {
      const response = await fetch("/api/notifications", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id }),
      });
      if (!response.ok) throw new Error();
      const readAt = new Date().toISOString();
      setItems((prev) => prev?.map((item) => (item.id === id ? { ...item, readAt } : item)) ?? null);
      setReadFailed(false);
    } catch {
      setReadFailed(true);
    }
  }

  return (
    <div>
      <div className="mb-4 flex items-center justify-between">
        <h1 className="text-2xl font-semibold tracking-tight text-foreground">Уведомления</h1>
        <span className={`text-xs ${connected ? "text-success" : "text-muted-foreground"}`}>
          {connected ? "● на связи" : "○ нет соединения"}
        </span>
      </div>
      {loadFailed && (
        <p role="alert" className="mb-3 text-sm text-danger">
          Не удалось загрузить уведомления.{' '}
          <button type="button" className="underline" onClick={() => void load()}>Повторить</button>
        </p>
      )}
      {readFailed && (
        <p role="alert" className="mb-3 text-sm text-danger">Не удалось отметить уведомление прочитанным. Нажмите на него ещё раз.</p>
      )}
      {items === null ? (
        !loadFailed && <p role="status" className="text-sm text-muted-foreground">Загружаем уведомления…</p>
      ) : items.length === 0 ? (
        <p className="text-sm text-muted-foreground">Уведомлений пока нет.</p>
      ) : (
        <ul className="space-y-2">
          {items.map((item) => {
            const href = notificationHref(item);
            return (
              <li
                key={item.id}
                className={`rounded-lg border p-3 ${
                  item.readAt ? "border-border bg-card" : "border-border bg-muted"
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <button
                    type="button"
                    onClick={() => void markRead(item.id)}
                    aria-label={`${item.titleRu} — ${item.readAt ? "прочитано" : "не прочитано"}`}
                    className="min-w-0 flex-1 cursor-pointer text-left"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-foreground/90">{item.titleRu}</span>
                      {item.actionRequired && (
                        <span className="rounded bg-warning/10 px-2 py-0.5 text-xs text-warning">
                          требуется действие
                        </span>
                      )}
                    </div>
                    {item.bodyRu && <p className="mt-1 text-sm text-muted-foreground">{item.bodyRu}</p>}
                  </button>
                  {item.kind === "weekly_digest" && item.entityType === "report" && item.entityId ? (
                    <a href={`/api/reports/${item.entityId}/download`} download onClick={() => void markRead(item.id)}
                      className="shrink-0 rounded-md border border-border px-2 py-1 text-xs hover:bg-background">
                      Скачать DOCX
                    </a>
                  ) : href && (
                    <Link
                      href={href as Route}
                      onClick={() => void markRead(item.id)}
                      className="shrink-0 rounded-md border border-border px-2 py-1 text-xs text-foreground/80 hover:bg-background"
                    >
                      Открыть
                    </Link>
                  )}
                </div>
                <span className="mt-2 block text-xs text-muted-foreground">
                  {formatMskDateTime(item.createdAt)}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
