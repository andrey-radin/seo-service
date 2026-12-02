"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

/**
 * §25 «Integrations»: внешние учётные записи и браузерные сессии.
 *
 * Секреты (ciphertext, ключи) сюда не попадают: показываем только провайдера,
 * scope, kind и статус хранимых ключей. Статус браузерной сессии админ
 * проставляет вручную — это не автоматика, а журналируемое действие.
 */

export interface CredentialView {
  id: string;
  scope: "workspace" | "project";
  provider: string;
  kind: "oauth" | "static";
  status: "valid" | "expired" | "revoked" | "unknown";
  lastCheckedAt: string | null;
  createdAt: string;
  projectId: string | null;
}

export interface BrowserSessionView {
  id: string;
  purpose: string;
  engine: string | null;
  projectId: string | null;
  status: string;
  profilePath: string;
  lastSuccessAt: string | null;
  lastError: string | null;
  volumeEncrypted: boolean;
  createdAt: string;
}

interface Props {
  initialCredentials: CredentialView[];
  initialSessions: BrowserSessionView[];
}

const SESSION_STATUS_LABELS: Record<string, string> = {
  active: "активна",
  expired: "истекла",
  captcha: "капча",
  login_required: "нужен вход",
  unknown: "неизвестно",
};

const CREDENTIAL_STATUS_COLOR: Record<string, string> = {
  valid: "text-emerald-600",
  expired: "text-amber-600",
  revoked: "text-red-600",
  unknown: "text-zinc-400",
};

export function IntegrationsAdminPanel({
  initialCredentials,
  initialSessions,
}: Props) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [purpose, setPurpose] = useState("serp");
  const [engine, setEngine] = useState("");
  const [projectId, setProjectId] = useState("");
  const [profilePath, setProfilePath] = useState("");
  const [creating, setCreating] = useState(false);

  async function updateSessionStatus(
    session: BrowserSessionView,
    status: BrowserSessionView["status"],
  ): Promise<void> {
    setPending(`session:${session.id}`);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch("/api/admin/integrations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "session.status", sessionId: session.id, status }),
      });
      const data = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) {
        setError(data.error ?? "Не удалось обновить сессию.");
        return;
      }
      setNotice("Статус сессии обновлён.");
      router.refresh();
    } catch {
      setError("Сетевая ошибка.");
    } finally {
      setPending(null);
    }
  }

  async function createSession(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    setCreating(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch("/api/admin/integrations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "session.create",
          purpose,
          engine: purpose === "neuro" ? engine : null,
          projectId: projectId.trim() === "" ? null : projectId.trim(),
          profilePath: profilePath.trim(),
        }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
        detail?: string;
      };
      if (!response.ok) {
        setError(data.detail ?? data.error ?? "Не удалось создать сессию.");
        return;
      }
      setNotice("Браузерная сессия создана (статус «неизвестно» до первого прогона).");
      setProfilePath("");
      setEngine("");
      setProjectId("");
      router.refresh();
    } catch {
      setError("Сетевая ошибка.");
    } finally {
      setCreating(false);
    }
  }

  return (
    <div>
      <h1 className="text-xl font-semibold text-zinc-900">Интеграции</h1>
      <p className="mt-2 max-w-3xl text-sm text-zinc-600">
        Хранилище учётных записей внешних сервисов (маскированное — секреты
        не отображаются) и браузерные сессии, статус которых проставляет админ.
      </p>

      {error && (
        <p className="mt-4 rounded bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>
      )}
      {notice && (
        <p className="mt-4 rounded bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{notice}</p>
      )}

      <section className="mt-6 rounded-lg border border-zinc-200 bg-white p-4">
        <h2 className="text-base font-medium text-zinc-500">Учётные записи</h2>
        {initialCredentials.length === 0 ? (
          <p className="mt-3 text-sm text-zinc-500">
            Учётные записи интеграций не добавлены. Ключи шифруются при хранении;
            здесь виден только статус.
          </p>
        ) : (
          <ul className="mt-3 divide-y divide-zinc-100">
            {initialCredentials.map((cred) => (
              <li key={cred.id} className="flex items-start justify-between gap-3 py-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium text-zinc-900">{cred.provider}</span>
                    <span className="rounded bg-zinc-100 px-2 py-0.5 text-xs text-zinc-600">
                      {cred.kind === "oauth" ? "OAuth" : "статика"}
                    </span>
                    <span className="rounded bg-zinc-100 px-2 py-0.5 text-xs text-zinc-600">
                      {cred.scope === "project" ? "проект" : "workspace"}
                    </span>
                    {cred.scope === "project" && cred.projectId && (
                      <span className="font-mono text-xs text-zinc-400">
                        {cred.projectId.slice(0, 8)}…
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-xs text-zinc-500">
                    создана: {new Date(cred.createdAt).toLocaleString("ru-RU")}
                    {cred.lastCheckedAt
                      ? ` · проверена: ${new Date(cred.lastCheckedAt).toLocaleString("ru-RU")}`
                      : ""}
                  </p>
                </div>
                <span className={`text-sm ${CREDENTIAL_STATUS_COLOR[cred.status]}`}>
                  {cred.status === "valid"
                    ? "рабочая"
                    : cred.status === "expired"
                      ? "истекла"
                      : cred.status === "revoked"
                        ? "отозвана"
                        : "статус неизвестен"}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="mt-6 rounded-lg border border-zinc-200 bg-white p-4">
        <h2 className="text-base font-medium text-zinc-500">Браузерные сессии</h2>

        <form
          onSubmit={(event) => void createSession(event)}
          className="mt-3 grid gap-2 rounded-md border border-zinc-200 bg-zinc-50 p-3 sm:grid-cols-2"
        >
          <label className="text-xs text-zinc-600">
            Назначение
            <select
              value={purpose}
              onChange={(event) => setPurpose(event.target.value)}
              className="mt-1 w-full rounded-md border border-zinc-300 px-2 py-1 text-sm"
            >
              <option value="serp">serp — выдача</option>
              <option value="wordstat">wordstat — Вордстат</option>
              <option value="neuro">neuro — нейро-сессия</option>
              <option value="render">render — рендер JS</option>
            </select>
          </label>
          {purpose === "neuro" && (
            <label className="text-xs text-zinc-600">
              Движок (обязателен для neuro)
              <input
                value={engine}
                onChange={(event) => setEngine(event.target.value)}
                placeholder="chrome"
                required
                className="mt-1 w-full rounded-md border border-zinc-300 px-2 py-1 font-mono text-sm"
              />
            </label>
          )}
          <label className="text-xs text-zinc-600">
            Проект (uuid, необязательно — session уровня workspace)
            <input
              value={projectId}
              onChange={(event) => setProjectId(event.target.value)}
              placeholder="00000000-0000-0000-0000-000000000000"
              className="mt-1 w-full rounded-md border border-zinc-300 px-2 py-1 font-mono text-sm"
            />
          </label>
          <label className="text-xs text-zinc-600 sm:col-span-2">
            Путь к профилю браузера (на шифрованном томе)
            <input
              value={profilePath}
              onChange={(event) => setProfilePath(event.target.value)}
              placeholder="D:/browser-profiles/serp"
              required
              className="mt-1 w-full rounded-md border border-zinc-300 px-2 py-1 font-mono text-sm"
            />
          </label>
          <div className="sm:col-span-2">
            <button
              type="submit"
              disabled={creating}
              className="rounded-md bg-zinc-900 px-3 py-1.5 text-sm text-white hover:bg-zinc-700 disabled:opacity-50"
            >
              {creating ? "Создание…" : "Создать сессию"}
            </button>
            <p className="mt-1 text-xs text-zinc-400">
              Новая сессия получает статус «неизвестно»: активным её делает только
              живой прогон. Флаг шифрования тома берётся из окружения.
            </p>
          </div>
        </form>

        {initialSessions.length === 0 ? (
          <p className="mt-1 text-xs text-zinc-500">
            Сессии создаются формой выше (§13.2: создание и обновление статуса — только через Admin UI).
          </p>
        ) : (
          <ul className="mt-3 divide-y divide-zinc-100">
            {initialSessions.map((session) => (
              <li key={session.id} className="py-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium text-zinc-900">
                        {session.purpose}
                        {session.engine ? ` · ${session.engine}` : ""}
                      </span>
                      <span
                        className={
                          session.status === "active"
                            ? "rounded bg-emerald-100 px-2 py-0.5 text-xs text-emerald-800"
                            : session.status === "captcha"
                              ? "rounded bg-amber-100 px-2 py-0.5 text-xs text-amber-800"
                              : "rounded bg-zinc-100 px-2 py-0.5 text-xs text-zinc-600"
                        }
                      >
                        {SESSION_STATUS_LABELS[session.status] ?? session.status}
                      </span>
                      {!session.volumeEncrypted && (
                        <span className="rounded bg-amber-100 px-2 py-0.5 text-xs text-amber-800">
                          нешифрованный том
                        </span>
                      )}
                    </div>
                    <p className="mt-1 font-mono text-xs text-zinc-500">{session.profilePath}</p>
                    <p className="mt-0.5 text-xs text-zinc-500">
                      {session.projectId
                        ? `проект ${session.projectId.slice(0, 8)}…`
                        : "workspace"}
                      {session.lastSuccessAt
                        ? ` · последний успех: ${new Date(session.lastSuccessAt).toLocaleString("ru-RU")}`
                        : ""}
                      {session.lastError ? ` · ошибка: ${session.lastError}` : ""}
                    </p>
                  </div>
                  <select
                    value={session.status}
                    onChange={(event) => void updateSessionStatus(session, event.target.value)}
                    disabled={pending !== null}
                    className="rounded-md border border-zinc-300 px-2 py-1 text-xs"
                  >
                    {Object.entries(SESSION_STATUS_LABELS).map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
