"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useFeedback } from "@/components/ui/feedback";
import { formatMskDateTime } from "@/lib/datetime";

/**
 * §25 «Users»: список пользователей и действия администратора.
 *
 * Данные приходят с сервера; каждое действие уходит в API
 * `/api/admin/users` (проверка роли на сервере) и сопровождается записью
 * в audit_log. Секретов (паролей) здесь нет: пароль вводится только при
 * создании и никогда не возвращается обратно.
 */

export interface AdminUserView {
  id: string;
  email: string;
  name: string;
  role: "user" | "admin";
  blockedAt: string | null;
  createdAt: string;
  sessionCount: number;
}

interface Props {
  currentUserId: string;
  initialUsers: AdminUserView[];
  workspaceId: string;
}

const ROLE_LABELS: Record<AdminUserView["role"], string> = {
  admin: "Администратор",
  user: "Пользователь",
};

export function UsersAdminPanel({ currentUserId, initialUsers, workspaceId }: Props) {
  const router = useRouter();
  const feedback = useFeedback();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);

  // Форма создания
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [newRole, setNewRole] = useState<AdminUserView["role"]>("user");

  async function call(action: string, payload: Record<string, unknown>): Promise<boolean> {
    setPending(action);
    setError(null);
    try {
      const response = await fetch("/api/admin/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, ...payload }),
      });
      const data = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) {
        setError(data.error ?? "Не удалось выполнить действие.");
        return false;
      }
      feedback.toast("Выполнено", "success");
      router.refresh();
      return true;
    } catch {
      setError("Сетевая ошибка.");
      return false;
    } finally {
      setPending(null);
    }
  }

  async function createUser(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    const ok = await call("create", {
      name,
      email,
      password,
      role: newRole,
    });
    if (ok) {
      setName("");
      setEmail("");
      setPassword("");
      setNewRole("user");
    }
  }

  async function toggleBlock(userRow: AdminUserView): Promise<void> {
    const action = userRow.blockedAt ? "unblock" : "block";
    if (action === "block") {
      const confirmed = await feedback.confirm({
        title: `Заблокировать ${userRow.name}?`,
        description: `${userRow.email}. Блокировка завершит все сессии.`,
        confirmLabel: "Заблокировать",
        tone: "danger",
      });
      if (!confirmed) return;
    }
    await call(action, { userId: userRow.id });
  }

  async function changeRole(userRow: AdminUserView, role: AdminUserView["role"]): Promise<void> {
    if (role === userRow.role) return;
    if (role === "user" && currentUserId === userRow.id) {
      setError("Нельзя снять роль администратора у себя.");
      return;
    }
    await call("role", { userId: userRow.id, role });
  }

  async function revokeSessions(userRow: AdminUserView): Promise<void> {
    if (currentUserId === userRow.id) {
      setError("Нельзя отозвать сессии текущей учётной записи.");
      return;
    }
    const confirmed = await feedback.confirm({
      title: `Завершить ${userRow.sessionCount} сессий?`,
      description: `Все сессии пользователя ${userRow.name} будут завершены.`,
      confirmLabel: "Завершить",
      tone: "danger",
    });
    if (!confirmed) return;
    await call("revoke.sessions", { userId: userRow.id });
  }

  return (
    <div>
      <h1 className="text-2xl font-semibold tracking-tight text-foreground">Пользователи</h1>
      <p className="mt-2 max-w-3xl text-sm text-muted-foreground">
        Создание, блокировка, роли и отзыв сессий в пределах вашего workspace
        ({workspaceId}). Каждое действие фиксируется в журнале аудита.
      </p>

      {error && (
        <p className="mt-4 rounded bg-danger/10 px-3 py-2 text-sm text-danger">{error}</p>
      )}

      {/* Создание пользователя */}
      <section className="mt-6 rounded-lg border border-border bg-card p-4">
        <h2 className="text-base font-medium text-muted-foreground">Новый пользователь</h2>
        <form onSubmit={(event) => void createUser(event)} className="mt-3 space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-sm">
              <span className="text-muted-foreground">Имя</span>
              <input
                type="text"
                value={name}
                onChange={(event) => setName(event.target.value)}
                required
                className="mt-1 w-full rounded-lg border border-border px-3 py-1 text-sm"
              />
            </label>
            <label className="block text-sm">
              <span className="text-muted-foreground">E-mail</span>
              <input
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                required
                className="mt-1 w-full rounded-lg border border-border px-3 py-1 text-sm"
              />
            </label>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-sm">
              <span className="text-muted-foreground">Пароль (мин. 12 символов)</span>
              <input
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                required
                minLength={12}
                className="mt-1 w-full rounded-lg border border-border px-3 py-1 text-sm"
              />
            </label>
            <label className="block text-sm">
              <span className="text-muted-foreground">Роль</span>
              <select
                value={newRole}
                onChange={(event) => setNewRole(event.target.value as AdminUserView["role"])}
                className="mt-1 w-full rounded-lg border border-border px-3 py-1 text-sm"
              >
                <option value="user">Пользователь</option>
                <option value="admin">Администратор</option>
              </select>
            </label>
          </div>
          <button
            type="submit"
            disabled={pending !== null}
            className="rounded-md bg-muted px-3 py-1 text-sm text-white disabled:opacity-50"
          >
            {pending === "create" ? "Создание…" : "Создать"}
          </button>
        </form>
      </section>

      {/* Список пользователей */}
      <section className="mt-6 rounded-lg border border-border bg-card p-4">
        <h2 className="text-base font-medium text-muted-foreground">
          Учётные записи ({initialUsers.length})
        </h2>
        {initialUsers.length === 0 ? (
          <p className="mt-3 text-sm text-muted-foreground">Нет пользователей.</p>
        ) : (
          <ul className="mt-3 divide-y divide-border">
            {initialUsers.map((userRow) => {
              const isSelf = userRow.id === currentUserId;
              const isBlocked = userRow.blockedAt !== null;
              return (
                <li key={userRow.id} className="py-3">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium text-foreground">
                          {userRow.name}
                        </span>
                        <span className="rounded bg-muted px-2 py-0.5 text-xs text-muted-foreground">
                          {ROLE_LABELS[userRow.role]}
                        </span>
                        {isSelf && (
                          <span className="rounded bg-success/10 px-2 py-0.5 text-xs text-success">
                            вы
                          </span>
                        )}
                        {isBlocked && (
                          <span className="rounded bg-danger/10 px-2 py-0.5 text-xs text-danger">
                            заблокирован
                          </span>
                        )}
                      </div>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {userRow.email} · сессий: {userRow.sessionCount} · создан{" "}
                        {formatMskDateTime(userRow.createdAt)}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {!isSelf && (
                        <select
                          value={userRow.role}
                          onChange={(event) =>
                            void changeRole(
                              userRow,
                              event.target.value as AdminUserView["role"],
                            )
                          }
                          disabled={pending !== null}
                          className="rounded-lg border border-border px-2 py-1 text-xs"
                        >
                          <option value="user">Пользователь</option>
                          <option value="admin">Администратор</option>
                        </select>
                      )}
                      {!isSelf && (
                        <button
                          type="button"
                          onClick={() => void toggleBlock(userRow)}
                          disabled={pending !== null}
                          className={
                            isBlocked
                              ? "rounded-lg border border-border px-2 py-1 text-xs text-foreground/80 disabled:opacity-50"
                              : "rounded-md border border-danger/30 px-2 py-1 text-xs text-danger disabled:opacity-50"
                          }
                        >
                          {isBlocked ? "Разблокировать" : "Заблокировать"}
                        </button>
                      )}
                      {!isSelf && userRow.sessionCount > 0 && (
                        <button
                          type="button"
                          onClick={() => void revokeSessions(userRow)}
                          disabled={pending !== null}
                          className="rounded-lg border border-border px-2 py-1 text-xs text-foreground/80 disabled:opacity-50"
                        >
                          Отозвать сессии
                        </button>
                      )}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
