"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

/**
 * Правила уведомлений workspace: включение/выключение по kind.
 * Пороги дедупа и severity приходят из seed/миграций и здесь не меняются.
 */

export interface NotificationRuleView {
  kind: string;
  enabled: boolean;
  severity: string;
  dedupWindowMinutes: number;
  actionRequired: boolean;
}

export default function NotificationRulesPanel({
  initialRules,
}: {
  initialRules: NotificationRuleView[];
}) {
  const router = useRouter();
  const [rules, setRules] = useState(initialRules);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function toggle(kind: string, enabled: boolean): Promise<void> {
    setPending(kind);
    setError(null);
    try {
      const response = await fetch("/api/admin/notification-rules", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind, enabled }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        setError(body.error ?? `HTTP ${response.status}`);
        return;
      }
      setRules((prev) => prev.map((rule) => (rule.kind === kind ? { ...rule, enabled } : rule)));
      router.refresh();
    } catch {
      setError("Ошибка сети");
    } finally {
      setPending(null);
    }
  }

  if (rules.length === 0) {
    return <p className="mt-3 text-sm text-muted-foreground">Правила уведомлений не заданы.</p>;
  }

  return (
    <div className="mt-3">
      {error && <p className="mb-2 text-xs text-danger">Не сохранено: {error}</p>}
      <ul className="max-h-64 divide-y divide-border overflow-y-auto">
        {rules.map((rule) => (
          <li key={rule.kind} className="flex items-center justify-between gap-3 py-1.5 text-sm">
            <label className="flex min-w-0 items-center gap-2">
              <input
                type="checkbox"
                checked={rule.enabled}
                disabled={pending === rule.kind}
                onChange={(event) => void toggle(rule.kind, event.target.checked)}
                className="size-4 shrink-0 accent-foreground"
              />
              <span className="truncate text-foreground/80">{rule.kind}</span>
            </label>
            <span className="shrink-0 text-xs text-muted-foreground">
              {rule.enabled ? "вкл" : "выкл"} · {rule.severity} · дедуп {rule.dedupWindowMinutes} мин
              {rule.actionRequired ? " · требует действия" : ""}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
