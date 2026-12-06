"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { Route } from "next";

export default function ProjectManagementActions({
  projectId,
  domain,
}: {
  projectId: string;
  domain: string;
}) {
  const router = useRouter();
  const [confirmDomain, setConfirmDomain] = useState("");
  const [pending, setPending] = useState<"export" | "delete" | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function run(action: "export" | "delete"): Promise<void> {
    setPending(action);
    setError(null);
    const input = action === "export"
      ? { projectId, includeEvidence: false }
      : { projectId, confirmDomain, fullClientDataPurge: false };
    try {
      const response = await fetch("/api/runs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "tool",
          id: action === "export" ? "project_export" : "project_delete",
          projectId,
          input,
        }),
      });
      const data = (await response.json()) as { error?: string; issues?: string[] };
      if (!response.ok) {
        setError(data.error ?? "Не удалось запустить операцию");
        return;
      }
      router.push((action === "export" ? `/projects/${projectId}/results` : "/projects") as Route);
      router.refresh();
    } catch {
      setError("Ошибка сети");
    } finally {
      setPending(null);
    }
  }

  return (
    <div className="space-y-4">
      {error && <p className="text-sm text-red-400">{error}</p>}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border p-3">
        <div>
          <div className="text-sm font-medium text-foreground/90">Экспорт данных проекта</div>
          <p className="mt-1 text-xs text-muted-foreground">Zip с краулом, находками, позициями, TO DO и нейро-метриками.</p>
        </div>
        <button
          type="button"
          disabled={pending !== null}
          onClick={() => void run("export")}
          className="rounded-md border border-border px-3 py-1.5 text-sm text-foreground/80 hover:bg-muted disabled:opacity-50"
        >
          {pending === "export" ? "Ставим в очередь…" : "Экспортировать"}
        </button>
      </div>

      <details className="rounded-md border border-red-500/30 bg-red-500/10/40 p-3">
        <summary className="cursor-pointer text-sm font-medium text-red-300">Удалить проект</summary>
        <p className="mt-2 text-xs text-red-400">
          Будут удалены данные проекта: краул, находки, семантика, позиции, контент и история.
          Для подтверждения введите домен <code>{domain}</code>.
        </p>
        <div className="mt-3 flex flex-wrap items-end gap-3">
          <label className="text-xs text-red-300">
            Домен проекта
            <input
              value={confirmDomain}
              onChange={(event) => setConfirmDomain(event.target.value)}
              placeholder={domain}
              autoComplete="off"
              className="mt-1 block w-56 rounded-md border border-red-500/30 bg-card px-2 py-1.5 text-sm text-foreground"
            />
          </label>
          <button
            type="button"
            disabled={pending !== null || confirmDomain !== domain}
            onClick={() => void run("delete")}
            className="rounded-md bg-red-600 px-3 py-1.5 text-sm text-white hover:bg-red-500 disabled:opacity-50"
          >
            {pending === "delete" ? "Ставим в очередь…" : "Удалить проект"}
          </button>
        </div>
      </details>
    </div>
  );
}
