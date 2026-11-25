"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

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
      <h1 className="text-xl font-semibold text-zinc-900">Кредиты</h1>
      <p className="mt-2 max-w-3xl text-sm text-zinc-600">
        Дневные лимиты и история операций за кредитный день <b>{date}</b> (MSK).
        Настройка лимита применяется к выбранной дате.
      </p>

      {error && (
        <p className="mt-4 rounded bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>
      )}
      {notice && (
        <p className="mt-4 rounded bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{notice}</p>
      )}

      {/* Прайс */}
      <section className="mt-6 rounded-lg border border-zinc-200 bg-white p-4">
        <h2 className="text-base font-medium text-zinc-500">Стоимость единиц</h2>
        {costs.length === 0 ? (
          <p className="mt-3 text-sm text-zinc-500">Прайс не заполнен.</p>
        ) : (
          <ul className="mt-3 divide-y divide-zinc-100">
            {costs.map((cost) => (
              <li key={cost.toolId} className="flex items-center justify-between py-2 text-sm">
                <span className="font-mono text-zinc-800">{cost.toolId}</span>
                <span className="text-zinc-600">
                  {fmt(cost.creditsPerUnit)} кр. / {cost.unit}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Пользователи */}
      <section className="mt-6 rounded-lg border border-zinc-200 bg-white p-4">
        <h2 className="text-base font-medium text-zinc-500">Остатки на сегодня</h2>
        {initialCredits.length === 0 ? (
          <p className="mt-3 text-sm text-zinc-500">Нет пользователей.</p>
        ) : (
          <ul className="mt-3 divide-y divide-zinc-100">
            {initialCredits.map((row) => {
              const isBlocked = row.blockedAt !== null;
              const limit = row.today?.dailyLimit ?? row.fallbackLimit;
              return (
                <li key={row.userId} className="py-3">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium text-zinc-900">{row.name}</span>
                        <span className="rounded bg-zinc-100 px-2 py-0.5 text-xs text-zinc-600">
                          {row.role === "admin" ? "админ" : "пользователь"}
                        </span>
                        {isBlocked && (
                          <span className="rounded bg-red-100 px-2 py-0.5 text-xs text-red-700">
                            заблокирован
                          </span>
                        )}
                      </div>
                      <p className="mt-1 text-xs text-zinc-500">{row.email}</p>
                    </div>
                    <div className="text-right text-sm">
                      {row.today ? (
                        <>
                          <p className="text-zinc-700">
                            {fmt(row.today.used)} / {fmt(limit)} кр. использовано
                          </p>
                          <p
                            className={
                              row.today.available <= 0
                                ? "font-semibold text-red-600"
                                : "text-zinc-500"
                            }
                          >
                            доступно: {fmt(row.today.available)}
                            {row.today.reserved > 0 ? ` (+${fmt(row.today.reserved)} резерв)` : ""}
                          </p>
                        </>
                      ) : (
                        <p className="text-zinc-400">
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
                          className="w-32 rounded-md border border-zinc-300 px-3 py-1 text-sm"
                          placeholder="Лимит"
                        />
                        <button
                          type="button"
                          onClick={() => void saveLimit(row.userId)}
                          disabled={pending !== null}
                          className="rounded-md bg-zinc-900 px-3 py-1 text-sm text-white disabled:opacity-50"
                        >
                          Сохранить
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingLimit(null);
                            setLimitInput("");
                          }}
                          className="rounded-md border border-zinc-300 px-3 py-1 text-sm text-zinc-700"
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
                        className="rounded-md border border-zinc-300 px-2 py-1 text-xs text-zinc-700 disabled:opacity-50"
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
      <section className="mt-6 rounded-lg border border-zinc-200 bg-white p-4">
        <h2 className="text-base font-medium text-zinc-500">История операций (ledger)</h2>
        {initialLedger.length === 0 ? (
          <p className="mt-3 text-sm text-zinc-500">Операций пока нет.</p>
        ) : (
          <ul className="mt-3 divide-y divide-zinc-100">
            {initialLedger.map((entry) => (
              <li key={entry.id} className="flex items-start justify-between py-2 text-sm">
                <div>
                  <span className="font-mono text-xs text-zinc-600">{entry.reason}</span>
                  <p className="mt-0.5 text-xs text-zinc-500">
                    пользователь: {entry.userId}
                    {entry.runId ? ` · run: ${entry.runId}` : ""}
                  </p>
                </div>
                <div className="text-right">
                  <span
                    className={
                      entry.delta >= 0 ? "text-emerald-600" : "text-red-600"
                    }
                  >
                    {entry.delta >= 0 ? "+" : ""}
                    {fmt(entry.delta)} кр.
                  </span>
                  <p className="text-xs text-zinc-400">
                    {new Date(entry.createdAt).toLocaleString("ru-RU")}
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
