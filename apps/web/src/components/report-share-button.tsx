"use client";

import { useState } from "react";

export interface ReportShareLinkView {
  id: string;
  expiresAt: string | null;
  revokedAt: string | null;
  allowDownload: boolean;
  viewCount: number;
  lastViewAt: string | null;
  createdAt: string;
}

function shareUrl(token: string): string {
  if (typeof window === "undefined") return `/api/share/${token}`;
  return `${window.location.origin}/api/share/${token}`;
}

function statusOf(link: ReportShareLinkView): string {
  if (link.revokedAt) return "отозвана";
  if (link.expiresAt && new Date(link.expiresAt).getTime() <= Date.now()) return "истекла";
  return link.expiresAt
    ? `до ${new Date(link.expiresAt).toLocaleDateString("ru-RU")}`
    : "бессрочно";
}

export default function ReportShareButton({ reportId }: { reportId: string }) {
  const [open, setOpen] = useState(false);
  const [links, setLinks] = useState<ReportShareLinkView[]>([]);
  const [expires, setExpires] = useState("7");
  const [createdUrl, setCreatedUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function load() {
    const response = await fetch(`/api/reports/${reportId}/share`, { cache: "no-store" });
    const data = (await response.json().catch(() => ({}))) as { links?: ReportShareLinkView[] };
    if (response.ok) setLinks(data.links ?? []);
  }

  async function toggle() {
    const next = !open;
    setOpen(next);
    setError(null);
    if (next) await load();
  }

  async function create() {
    setBusy(true);
    setError(null);
    try {
      const expiresInDays = expires === "never" ? null : Number(expires);
      const response = await fetch(`/api/reports/${reportId}/share`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expiresInDays, allowDownload: true }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        token?: string;
        error?: string;
      };
      if (!response.ok || !data.token) {
        setError(data.error ?? "Не удалось создать ссылку");
        return;
      }
      setCreatedUrl(shareUrl(data.token));
      await load();
    } catch {
      setError("Ошибка сети");
    } finally {
      setBusy(false);
    }
  }

  async function revoke(id: string) {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/reports/${reportId}/share`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id }),
      });
      if (!response.ok) {
        const data = (await response.json().catch(() => ({}))) as { error?: string };
        setError(data.error ?? "Не удалось отозвать ссылку");
        return;
      }
      await load();
    } catch {
      setError("Ошибка сети");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-1">
      <button
        type="button"
        onClick={() => void toggle()}
        className="text-xs font-medium text-muted-foreground hover:text-foreground"
        aria-expanded={open}
      >
        {open ? "Скрыть ссылки" : "Поделиться"}
      </button>
      {open && (
        <div className="mt-2 rounded-lg border border-border p-3 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <label className="text-muted-foreground">
              Срок
              <select
                value={expires}
                onChange={(event) => setExpires(event.target.value)}
                className="ml-2 rounded-md border border-border bg-card px-2 py-1 text-foreground"
              >
                <option value="1">1 день</option>
                <option value="7">7 дней</option>
                <option value="30">30 дней</option>
                <option value="never">Бессрочно</option>
              </select>
            </label>
            <button
              type="button"
              disabled={busy}
              onClick={() => void create()}
              className="rounded-md bg-foreground px-2.5 py-1 font-medium text-background disabled:opacity-50"
            >
              Создать ссылку
            </button>
          </div>
          {error && <p className="mt-2 text-danger">{error}</p>}
          {createdUrl && (
            <div className="mt-2 rounded-md bg-muted p-2">
              <p className="text-muted-foreground">Ссылка показывается один раз:</p>
              <code className="mt-1 block break-all text-foreground">{createdUrl}</code>
              <button
                type="button"
                onClick={() => void navigator.clipboard?.writeText(createdUrl)}
                className="mt-1 text-success hover:underline"
              >
                Скопировать
              </button>
            </div>
          )}
          {links.length > 0 && (
            <ul className="mt-2 space-y-1">
              {links.map((link) => (
                <li key={link.id} className="flex flex-wrap items-center justify-between gap-2">
                  <span className={link.revokedAt ? "text-muted-foreground" : "text-foreground"}>
                    {statusOf(link)} · просмотров {link.viewCount}
                  </span>
                  {!link.revokedAt && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void revoke(link.id)}
                      className="text-danger hover:underline disabled:opacity-50"
                    >
                      Отозвать
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
