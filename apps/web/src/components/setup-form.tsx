"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

/** First-run: создать admin. Показ/скрытие секции кода. */
export default function SetupForm() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [workspaceName, setWorkspaceName] = useState("");
  const [setupCode, setSetupCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const response = await fetch("/api/setup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, name, password, workspaceName, setupCode }),
      });
      const data = (await response.json()) as { error?: string };
      if (!response.ok) {
        setError(data.error ?? "Не удалось создать администратора");
        setLoading(false);
        return;
      }
      router.push("/");
      router.refresh();
    } catch {
      setError("Ошибка сети");
      setLoading(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <div>
        <label className="block text-sm font-medium text-foreground/80">
          Email администратора
        </label>
        <input
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          required
          className="mt-1 w-full rounded-lg border border-border px-3 py-2"
        />
      </div>
      <div>
        <label className="block text-sm font-medium text-foreground/80">Имя</label>
        <input
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          required
          className="mt-1 w-full rounded-lg border border-border px-3 py-2"
        />
      </div>
      <div>
        <label className="block text-sm font-medium text-foreground/80">Пароль (12+ символов)</label>
        <input
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
          minLength={12}
          className="mt-1 w-full rounded-lg border border-border px-3 py-2"
        />
      </div>
      <div>
        <label className="block text-sm font-medium text-foreground/80">Название workspace</label>
        <input
          type="text"
          value={workspaceName}
          onChange={(e) => setWorkspaceName(e.target.value)}
          placeholder="SEO-center"
          className="mt-1 w-full rounded-lg border border-border px-3 py-2"
        />
      </div>
      <div>
        <label className="block text-sm font-medium text-foreground/80">Setup-код</label>
        <input
          type="text"
          value={setupCode}
          onChange={(e) => setSetupCode(e.target.value)}
          required
          className="mt-1 w-full rounded-lg border border-border px-3 py-2 font-mono"
        />
        <p className="mt-1 text-xs text-muted-foreground">
          Одноразовый код из SETUP_CODE в .env сервера.
        </p>
      </div>
      {error && <p className="text-sm text-red-400">{error}</p>}
      <button
        type="submit"
        disabled={loading}
        className="w-full rounded-md bg-amber-600 py-2 text-white hover:bg-amber-500 disabled:opacity-50"
      >
        {loading ? "Создание…" : "Создать администратора"}
      </button>
    </form>
  );
}
