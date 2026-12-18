"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { formatMskDateTime } from "@/lib/datetime";

/**
 * §25 «Credits»: лимиты пользователей и история операций.
 *
 * Данные приходят с сервера; изменение дневного лимита уходит в API
 * `/api/admin/credits` (проверка роли на сервере) и пишется в audit_log.
 * Суммы — реальные из `credits`/`credit_ledger`; где строки нет — честный
 * «нет данных».
 */

export interface AdminCreditRowView {
  userId: string;
  email: string;
  name: string;
  role: string;
  blockedAt: string | null;
  today: { used: number; reserved: number; dailyLimit: number; available: number } | null;
  fallbackLimit: number;
}

export interface LedgerRowView {
  id: string;
  userId: string;
  runId: string | null;
  delta: number;
  reason: string;
  createdAt: string;
}

export interface ToolCostView {
  toolId: string;
  creditsPerUnit: number;
  unit: string;
}

interface Props {
  date: string;
  initialCredits: AdminCreditRowView[];
  initialLedger: LedgerRowView[];
  costs: ToolCostView[];
}

function fmt(value: number): string {
  return value.toLocaleString("ru-RU", { maximumFractionDigits: 2 });
}

export function CreditsAdminPanel({ date, initialCredits, initialLedger, costs }: Props) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  // В каком пользователе открыт ввод лимита.
  const [editingLimit, setEditingLimit] = useState<string | null>(null);
  const [limitInput, setLimitInput] = useState("");

  async function saveLimit(userId: string): Promise<void> {
    const dailyLimit = Number(limitInput);
    if (!Number.isFinite(dailyLimit) || dailyLimit < 0) {
      setError("Лимит должен быть числом ≥ 0.");
      return;
    }
    setPending(`limit:${userId}`);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch("/api/admin/credits", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "limit", userId, dailyLimit }),
      });
      const data = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) {
        setError(data.error ?? "Не удалось сохранить лимит.");
        return;
      }
      setNotice("Лимит сохранён.");
      setEditingLimit(null);
      router.refresh();
    } catch {
      setError("Сетевая ошибка.");
    } finally {
      setPending(null);
    }
  }

  return (
    <div>
      <h1 className="text-2xl font-semibold tracking-tight text-foreground">Кредиты</h1>
      <p className="mt-2 max-w-3xl text-sm text-muted-foreground">
        Дневные лимиты и история операций за кредитный день <b>{date}</b> (MSK).
        Настройка лимита применяется к выбранной дате.
      </p>

      {error && (
        <p className="mt-4 rounded bg-danger/10 px-3 py-2 text-sm text-danger">{error}</p>
      )}
      {notice && (
        <p className="mt-4 rounded bg-success/10 px-3 py-2 text-sm text-success">{notice}</p>
      )}

      {/* Прайс */}
      <section className="mt-6 rounded-lg border border-border bg-card p-4">
        <h2 className="text-base font-medium text-muted-foreground">Стоимость единиц</h2>
        {costs.length === 0 ? (
          <p className="mt-3 text-sm text-muted-foreground">Прайс не заполнен.</p>
        ) : (
          <ul className="mt-3 divide-y divide-border">
            {costs.map((cost) => (
              <li key={cost.toolId} className="flex items-center justify-between py-2 text-sm">
                <span className="font-mono text-foreground/90">{cost.toolId}</span>
                <span className="text-muted-foreground">
                  {fmt(cost.creditsPerUnit)} кр. / {cost.unit}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Пользователи */}
      <section className="mt-6 rounded-lg border border-border bg-card p-4">
        <h2 className="text-base font-medium text-muted-foreground">Остатки на сегодня</h2>
        {initialCredits.length === 0 ? (
          <p className="mt-3 text-sm text-muted-foreground">Нет пользователей.</p>
        ) : (
          <ul className="mt-3 divide-y divide-border">
            {initialCredits.map((row) => {
              const isBlocked = row.blockedAt !== null;
              const limit = row.today?.dailyLimit ?? row.fallbackLimit;
              return (
                <li key={row.userId} className="py-3">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium text-foreground">{row.name}</span>
                        <span className="rounded bg-muted px-2 py-0.5 text-xs text-muted-foreground">
                          {row.role === "admin" ? "админ" : "пользователь"}
                        </span>
                        {isBlocked && (
                          <span className="rounded bg-danger/10 px-2 py-0.5 text-xs text-danger">
                            заблокирован
                          </span>
                        )}
                      </div>
                      <p className="mt-1 text-xs text-muted-foreground">{row.email}</p>
                    </div>
                    <div className="text-right text-sm">
                      {row.today ? (
                        <>
                          <p className="text-foreground/80">
                            {fmt(row.today.used)} / {fmt(limit)} кр. использовано
                          </p>
                          <p
                            className={
                              row.today.available <= 0
                                ? "font-semibold text-danger"
                                : "text-muted-foreground"
                            }
                          >
                            доступно: {fmt(row.today.available)}
                            {row.today.reserved > 0 ? ` (+${fmt(row.today.reserved)} резерв)` : ""}
                          </p>
                        </>
                      ) : (
                        <p className="text-muted-foreground">
                          нет данных · лимит {fmt(limit)} кр.
                        </p>
                      )}
                    </div>
                  </div>
                  <div className="mt-2 flex items-center gap-2">
                    {editingLimit === row.userId ? (
                      <>
                        <input
                          type="number"
                          min={0}
                          value={limitInput}
                          onChange={(event) => setLimitInput(event.target.value)}
                          className="w-32 rounded-lg border border-border px-3 py-1 text-sm"
                          placeholder="Лимит"
                        />
                        <button
                          type="button"
                          onClick={() => void saveLimit(row.userId)}
                          disabled={pending !== null}
                          className="rounded-md bg-muted px-3 py-1 text-sm text-white disabled:opacity-50"
                        >
                          Сохранить
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingLimit(null);
                            setLimitInput("");
                          }}
                          className="rounded-lg border border-border px-3 py-1 text-sm text-foreground/80"
                        >
                          Отмена
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setEditingLimit(row.userId);
                          setLimitInput(String(limit));
                        }}
                        disabled={pending !== null}
                        className="rounded-lg border border-border px-2 py-1 text-xs text-foreground/80 disabled:opacity-50"
                      >
                        Задать лимит на {date}
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* Ledger */}
      <section className="mt-6 rounded-lg border border-border bg-card p-4">
        <h2 className="text-base font-medium text-muted-foreground">История операций (ledger)</h2>
        {initialLedger.length === 0 ? (
          <p className="mt-3 text-sm text-muted-foreground">Операций пока нет.</p>
        ) : (
          <ul className="mt-3 divide-y divide-border">
            {initialLedger.map((entry) => (
              <li key={entry.id} className="flex items-start justify-between py-2 text-sm">
                <div>
                  <span className="font-mono text-xs text-muted-foreground">{entry.reason}</span>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    пользователь: {entry.userId}
                    {entry.runId ? ` · run: ${entry.runId}` : ""}
                  </p>
                </div>
                <div className="text-right">
                  <span
                    className={
                      entry.delta >= 0 ? "text-success" : "text-danger"
                    }
                  >
                    {entry.delta >= 0 ? "+" : ""}
                    {fmt(entry.delta)} кр.
                  </span>
                  <p className="text-xs text-muted-foreground">
                    {formatMskDateTime(entry.createdAt)}
                  </p>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
