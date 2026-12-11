"use client";

import { useState } from "react";

/**
 * Смена пароля текущего пользователя: форма отправляет оба пароля напрямую
 * в better-auth (/api/auth/change-password), поэтому текущий пароль проверяет
 * сервер, а не клиент.
 */
export default function ChangePasswordForm() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [pending, setPending] = useState(false);

  async function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setDone(false);
    if (next.length < 12) {
      setError("Новый пароль должен быть не короче 12 символов.");
      return;
    }
    if (next !== confirm) {
      setError("Новый пароль и подтверждение не совпадают.");
      return;
    }
    setPending(true);
    try {
      const response = await fetch("/api/auth/change-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          currentPassword: current,
          newPassword: next,
          revokeOtherSessions: true,
        }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        code?: string;
        error?: string;
        message?: string;
      };
      if (!response.ok) {
        const raw = `${data.code ?? ""} ${data.error ?? ""} ${data.message ?? ""}`;
        setError(
          /invalid_password|invalid password/i.test(raw)
            ? "Неверный текущий пароль."
            : data.message ?? data.error ?? "Не удалось изменить пароль.",
        );
        return;
      }
      setDone(true);
      setCurrent("");
      setNext("");
      setConfirm("");
    } catch {
      setError("Ошибка сети.");
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="mt-4 max-w-md space-y-4">
      <div>
        <label htmlFor="current-password" className="block text-sm font-medium text-foreground/80">
          Текущий пароль
        </label>
        <input
          id="current-password"
          name="current-password"
          type="password"
          autoComplete="current-password"
          value={current}
          onChange={(event) => setCurrent(event.target.value)}
          required
          className="mt-1 w-full rounded-lg border border-border px-3 py-2 text-sm"
        />
      </div>
      <div>
        <label htmlFor="new-password" className="block text-sm font-medium text-foreground/80">
          Новый пароль
        </label>
        <input
          id="new-password"
          name="new-password"
          type="password"
          autoComplete="new-password"
          value={next}
          onChange={(event) => setNext(event.target.value)}
          required
          minLength={12}
          className="mt-1 w-full rounded-lg border border-border px-3 py-2 text-sm"
        />
        <p className="mt-1 text-xs text-muted-foreground">Не короче 12 символов.</p>
      </div>
      <div>
        <label htmlFor="confirm-password" className="block text-sm font-medium text-foreground/80">
          Повторите новый пароль
        </label>
        <input
          id="confirm-password"
          name="confirm-password"
          type="password"
          autoComplete="new-password"
          value={confirm}
          onChange={(event) => setConfirm(event.target.value)}
          required
          className="mt-1 w-full rounded-lg border border-border px-3 py-2 text-sm"
        />
      </div>
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      {done && (
        <p role="status" className="text-sm text-success">
          Пароль изменён. Остальные сессии завершены.
        </p>
      )}
      <button
        type="submit"
        disabled={pending}
        className="rounded-md bg-emerald-600 px-3 py-2 text-sm text-white hover:bg-emerald-500 disabled:opacity-50"
      >
        {pending ? "Сохраняем…" : "Изменить пароль"}
      </button>
    </form>
  );
}
