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
        <h1 className="text-xl font-semibold text-zinc-900">Уведомления</h1>
        <span className={`text-xs ${connected ? "text-emerald-600" : "text-zinc-400"}`}>
          {connected ? "● на связи" : "○ нет соединения"}
        </span>
      </div>
      {items.length === 0 ? (
        <p className="text-sm text-zinc-500">Уведомлений пока нет.</p>
      ) : (
        <ul className="space-y-2">
          {items.map((item) => (
            <li
              key={item.id}
              onClick={() => void markRead(item.id)}
              className={`cursor-pointer rounded-lg border p-3 ${
                item.readAt ? "border-zinc-200 bg-white" : "border-zinc-300 bg-zinc-50"
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="font-medium text-zinc-800">{item.titleRu}</span>
                {item.actionRequired && (
                  <span className="rounded bg-amber-100 px-2 py-0.5 text-xs text-amber-700">
                    требуется действие
                  </span>
                )}
              </div>
              {item.bodyRu && <p className="mt-1 text-sm text-zinc-600">{item.bodyRu}</p>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
