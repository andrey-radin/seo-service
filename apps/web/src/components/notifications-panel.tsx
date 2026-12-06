"use client";

import { useEffect, useState } from "react";

interface NotificationItem {
  id: string;
  kind: string;
  severity: string;
  titleRu: string;
  bodyRu: string;
  actionRequired: boolean;
  readAt: string | null;
  createdAt: string;
}

/** Центр уведомлений: лента + live-дополнение по SSE (§24). */
export default function NotificationsPanel() {
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    fetch("/api/notifications")
      .then((response) => response.json())
      .then((data: { items: NotificationItem[] }) => setItems(data.items ?? []))
      .catch(() => undefined);

    const events = new EventSource("/api/notifications/stream");
    events.onopen = () => setConnected(true);
    events.onerror = () => setConnected(false);
    events.onmessage = (event) => {
      try {
        const parsed = JSON.parse(event.data) as NotificationItem;
        if (parsed && parsed.id) {
          setItems((prev) => [parsed, ...prev].slice(0, 100));
        }
      } catch {
        /* ignore */
      }
    };
    return () => events.close();
  }, []);

  async function markRead(id: string) {
    await fetch("/api/notifications", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id }),
    });
    setItems((prev) => prev.map((item) => (item.id === id ? { ...item, readAt: new Date().toISOString() } : item)));
  }

  return (
    <div>
      <div className="mb-4 flex items-center justify-between">
        <h1 className="text-2xl font-semibold tracking-tight text-foreground">Уведомления</h1>
        <span className={`text-xs ${connected ? "text-emerald-400" : "text-muted-foreground"}`}>
          {connected ? "● на связи" : "○ нет соединения"}
        </span>
      </div>
      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">Уведомлений пока нет.</p>
      ) : (
        <ul className="space-y-2">
          {items.map((item) => (
            <li
              key={item.id}
              onClick={() => void markRead(item.id)}
              className={`cursor-pointer rounded-lg border p-3 ${
                item.readAt ? "border-border bg-card" : "border-border bg-muted"
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="font-medium text-foreground/90">{item.titleRu}</span>
                {item.actionRequired && (
                  <span className="rounded bg-amber-500/10 px-2 py-0.5 text-xs text-amber-400">
                    требуется действие
                  </span>
                )}
              </div>
              {item.bodyRu && <p className="mt-1 text-sm text-muted-foreground">{item.bodyRu}</p>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
