"use client";

import { useEffect, useState } from "react";

type Provider = "yandex_webmaster" | "yandex_metrika";

interface SafeCredential { provider: string; status: string; configured: boolean; lastCheckedAt: string | null }
interface RegionBinding { status: string; region: string | null; regionName: string | null; validated: boolean; availableRegions: Array<{ id: number; name: string }>; reason: string | null }
interface View { credentials: SafeCredential[]; integration: { webmasterHostId: string | null; metrikaCounterId: string | null; status: string } | null; envFallback: Record<string, boolean>; regionBinding: RegionBinding | null }

const REGION_STATUS: Record<string, string> = {
  bound: "привязан",
  project_setting: "из настроек проекта",
  unbound: "не выбран",
  unavailable: "недоступно",
};

const PROVIDERS: Array<{ id: Provider; title: string; tokenLabel: string; extraLabel: string }> = [
  { id: "yandex_webmaster", title: "Яндекс.Вебмастер", tokenLabel: "OAuth-токен Вебмастера", extraLabel: "ID хоста Вебмастера" },
  { id: "yandex_metrika", title: "Яндекс.Метрика", tokenLabel: "OAuth-токен Метрики", extraLabel: "ID счётчика Метрики" },
];

export default function ProjectIntegrationsPanel({ projectId }: { projectId: string }) {
  const [view, setView] = useState<View | null>(null);
  const [msg, setMsg] = useState<string>("");
  const [forms, setForms] = useState<Record<Provider, { token: string; extra: string }>>({
    yandex_webmaster: { token: "", extra: "" },
    yandex_metrika: { token: "", extra: "" },
  });

  async function reload() {
    const r = await fetch(`/api/projects/${projectId}/integrations`, { cache: "no-store" });
    if (r.ok) setView(await r.json());
  }

  useEffect(() => { void reload(); }, [projectId]);

  async function post(path: string, body: unknown) {
    const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const data = await r.json().catch(() => ({}));
    setMsg(typeof data?.message === "string" ? data.message : data?.ok ? "ok" : (data?.error ?? "ошибка"));
    await reload();
  }

  function body(provider: Provider) {
    const f = forms[provider];
    return {
      provider,
      token: f.token || undefined,
      ...(provider === "yandex_webmaster" ? { webmasterHostId: f.extra || null } : { metrikaCounterId: f.extra || null }),
    };
  }

  return (
    <div className="space-y-3">
      <h3 className="text-base font-medium text-foreground/80">Проектные интеграции</h3>
      {msg ? <p className="text-xs text-muted-foreground">{msg}</p> : null}
      {PROVIDERS.map((p) => {
        const cred = view?.credentials.find((c) => c.provider === p.id);
        const extraValue = p.id === "yandex_webmaster" ? view?.integration?.webmasterHostId : view?.integration?.metrikaCounterId;
        return (
          <div key={p.id} className="rounded-lg border border-border p-3 text-sm">
            <div className="flex items-center justify-between">
              <span className="font-medium">{p.title}</span>
              <span className="text-xs text-muted-foreground">
                {cred?.configured ? "сохранён" : view?.envFallback[p.id] ? "ключ из настроек сервера" : "не подключено"}
              </span>
            </div>
            <label className="mt-2 block text-xs text-muted-foreground">
              {p.tokenLabel}
              <input
                type="password"
                className="mt-0.5 w-full rounded border border-border px-2 py-1 text-xs"
                placeholder={cred?.configured ? "Сохранён — введите новый для ротации" : "Не задан"}
                value={forms[p.id].token}
                onChange={(e) => setForms((s) => ({ ...s, [p.id]: { ...s[p.id], token: e.target.value } }))}
                autoComplete="off"
              />
            </label>
            <label className="mt-2 block text-xs text-muted-foreground">
              {p.extraLabel}
              <input
                type="text"
                className="mt-0.5 w-full rounded border border-border px-2 py-1 text-xs"
                placeholder="Не задан"
                value={forms[p.id].extra || extraValue || ""}
                onChange={(e) => setForms((s) => ({ ...s, [p.id]: { ...s[p.id], extra: e.target.value } }))}
              />
            </label>
            <div className="mt-2 flex gap-2">
              <button className="rounded border border-border px-2 py-1 text-xs" onClick={() => void post(`/api/projects/${projectId}/integrations/test-connection`, body(p.id))}>проверить</button>
              <button className="rounded border border-border px-2 py-1 text-xs" onClick={() => void post(`/api/projects/${projectId}/integrations`, { ...body(p.id), action: "save" })}>сохранить</button>
              <button className="rounded border border-border px-2 py-1 text-xs" onClick={() => void post(`/api/projects/${projectId}/integrations`, { provider: p.id, action: "revoke" })}>отозвать</button>
            </div>
          </div>
        );
      })}
      <div className="rounded-lg border border-border p-3 text-sm">
        <div className="flex items-center justify-between">
          <span className="font-medium">Привязка региона</span>
          <span className="text-xs text-muted-foreground">{view?.regionBinding ? (REGION_STATUS[view.regionBinding.status] ?? view.regionBinding.status) : "нет данных"}</span>
        </div>
        {view?.regionBinding?.region ? (
          <p className="mt-1 text-xs text-muted-foreground">
            Регион: <span className="font-medium">{view.regionBinding.regionName ?? view.regionBinding.region}</span>
            {" "}(код {view.regionBinding.region})
            {view.regionBinding.validated ? " — подтверждён Вебмастером" : " — справочник не подтвердил"}
          </p>
        ) : null}
        {view?.regionBinding?.reason ? <p className="mt-1 text-xs text-muted-foreground">{view.regionBinding.reason}</p> : null}
        {view?.regionBinding && view.regionBinding.status !== "bound" && view.regionBinding.availableRegions.length > 0 ? (
          <p className="mt-1 text-xs text-muted-foreground">
            Справочник /pro/regions ({view.regionBinding.availableRegions.length}):{" "}
            {view.regionBinding.availableRegions.slice(0, 5).map((r) => `${r.name} (${r.id})`).join(", ")}
            {view.regionBinding.availableRegions.length > 5 ? "…" : ""}
          </p>
        ) : null}
        {!view?.regionBinding ? <p className="mt-1 text-xs text-muted-foreground">Общий ключ Яндекса не настроен на сервере — привязку региона проверить нельзя</p> : null}
      </div>
    </div>
  );
}
