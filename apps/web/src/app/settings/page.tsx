import { requireUser } from "@/lib/session";
import { hasCloudSearchKey } from "@seo/shared";
import { serverEnv } from "@/lib/server-env";
import { listAcceptances, listApiKeys, listShareLinks } from "@seo/db";
import { getDb } from "@/lib/db";
import { ACCEPTANCE_TEXTS } from "@/lib/acceptances";
import AppShell from "@/components/app-shell";
import AcceptancesPanel from "@/components/acceptances-panel";
import ApiKeysPanel from "@/components/api-keys-panel";
import ShareLinksPanel from "@/components/share-links-panel";
import EnvKeysPanel, { type EnvKeyView } from "@/components/env-keys-panel";
import type { ShareLinkPublic } from "@seo/db";

export const dynamic = "force-dynamic";

/** Настройки: статус окружения и интеграций (без секретов), согласия §25. */
export default async function SettingsPage() {
  const user = await requireUser();
  const env = serverEnv();
  const db = getDb();
  const accepted = await listAcceptances(db, user.id);
  const apiKeys = await listApiKeys(db, {
    workspaceId: user.workspaceId,
    userId: user.role === "admin" ? undefined : user.id,
  });
  const shares = await listShareLinks(db, {
    workspaceId: user.workspaceId,
    userId: user.id,
    role: user.role,
  });
  const shareLinks = shares.map((link: ShareLinkPublic) => ({
    id: link.id,
    targetType: link.targetType,
    targetId: link.targetId,
    allowDownload: link.allowDownload,
    createdByEmail: link.createdByEmail,
    createdAt: link.createdAt.toISOString(),
    expiresAt: link.expiresAt ? link.expiresAt.toISOString() : null,
    revokedAt: link.revokedAt ? link.revokedAt.toISOString() : null,
    viewCount: link.viewCount,
    lastViewAt: link.lastViewAt ? link.lastViewAt.toISOString() : null,
  }));

  const integrations = [
    { name: "Yandex Search API (cloud)", enabled: hasCloudSearchKey(env) },
    { name: "Yandex Cloud Wordstat", enabled: Boolean(env.YANDEX_CLOUD_WORDSTAT_API_KEY && env.YANDEX_CLOUD_WORDSTAT_FOLDER_ID) },
    { name: "Google PSI", enabled: Boolean(env.GOOGLE_PSI_API_KEY) },
    { name: "OpenCode GO", enabled: Boolean(env.OPENCODE_GO_BASE_URL) },
  ];

  // Ключи для admin-панели (§28: маскированные, значения не возвращаются).
  const envKeyRows: EnvKeyView[] = user.role === "admin"
    ? [
        { name: "YANDEX_SEARCH_API_KEY", description: "Ключ Search API", configured: Boolean(env.YANDEX_SEARCH_API_KEY), masked: null },
        { name: "YANDEX_FOLDER_ID", description: "Каталог Yandex Cloud", configured: Boolean(env.YANDEX_FOLDER_ID), masked: null },
        { name: "YANDEX_WEBMASTER_TOKEN", description: "OAuth-токен Вебмастера", configured: Boolean(env.YANDEX_WEBMASTER_TOKEN), masked: null },
        { name: "YANDEX_WEBMASTER_USER_ID", description: "user_id Вебмастера", configured: Boolean(env.YANDEX_WEBMASTER_USER_ID), masked: null },
        { name: "YANDEX_WEBMASTER_HOST_ID", description: "host_id Вебмастера", configured: Boolean(env.YANDEX_WEBMASTER_HOST_ID), masked: null },
        { name: "YANDEX_CLOUD_WORDSTAT_API_KEY", description: "Ключ Wordstat", configured: Boolean(env.YANDEX_CLOUD_WORDSTAT_API_KEY), masked: null },
        { name: "YANDEX_CLOUD_WORDSTAT_FOLDER_ID", description: "Каталог Wordstat", configured: Boolean(env.YANDEX_CLOUD_WORDSTAT_FOLDER_ID), masked: null },
        { name: "GOOGLE_PSI_API_KEY", description: "Ключ Google PSI", configured: Boolean(env.GOOGLE_PSI_API_KEY), masked: null },
        { name: "GSC_ACCESS_TOKEN", description: "GSC OAuth-токен", configured: Boolean(env.GSC_ACCESS_TOKEN), masked: null },
        { name: "GSC_SITE_URL", description: "GSC property", configured: Boolean(env.GSC_SITE_URL), masked: null },
        { name: "INDEXNOW_KEY", description: "Ключ IndexNow", configured: Boolean(env.INDEXNOW_KEY), masked: null },
        { name: "LLM_API_KEY", description: "Ключ LLM-провайдера", configured: Boolean(env.LLM_API_KEY), masked: null },
        { name: "LLM_BASE_URL", description: "Базовый URL LLM", configured: Boolean(env.LLM_BASE_URL), masked: null },
        { name: "LLM_MODEL", description: "Модель LLM", configured: Boolean(env.LLM_MODEL), masked: null },
      ].map((row) => ({ ...row, masked: row.configured ? "••••••" : null }))
    : [];

  return (
    <AppShell>
      <h1 className="text-xl font-semibold text-zinc-900">Настройки</h1>
      <section className="mt-6 rounded-lg border border-zinc-200 bg-white p-4">
        <h2 className="text-base font-medium text-zinc-500">Дефолты системы (из коробки)</h2>
        <p className="mt-1 text-xs text-zinc-400">
          Эти значения применяются автоматически, без ручной настройки. Переопределяются в .env.
        </p>
        <div className="mt-3 grid grid-cols-1 gap-x-8 gap-y-2 text-sm sm:grid-cols-2">
          <div className="flex justify-between gap-4"><span className="text-zinc-600">APP_URL</span><span className="text-zinc-800">http://localhost:3000</span></div>
          <div className="flex justify-between gap-4"><span className="text-zinc-600">Краулер: глубина / таймаут / лимит</span><span className="text-zinc-800">5 / 20 с / 2 МБ</span></div>
          <div className="flex justify-between gap-4"><span className="text-zinc-600">Параллельность: crawl / llm / reports</span><span className="text-zinc-800">2 / 2 / 2</span></div>
          <div className="flex justify-between gap-4"><span className="text-zinc-600">SERP / нейро: параллельность на движок</span><span className="text-zinc-800">1 / 1</span></div>
          <div className="flex justify-between gap-4"><span className="text-zinc-600">Браузерные сессии (макс)</span><span className="text-zinc-800">3</span></div>
          <div className="flex justify-between gap-4"><span className="text-zinc-600">LLM: таймаут / месячный бюджет</span><span className="text-zinc-800">60 с / $10</span></div>
          <div className="flex justify-between gap-4"><span className="text-zinc-600">User-Agent краулера</span><span className="text-zinc-800">seo-service-crawler/0.1</span></div>
          <div className="flex justify-between gap-4"><span className="text-zinc-600">Ключ шифрования (master key)</span><span className="text-zinc-800">infra/keys/master.key v1</span></div>
        </div>
      </section>
      <section className="mt-6 rounded-lg border border-zinc-200 bg-white p-4">
        <h2 className="text-base font-medium text-zinc-500">Интеграции</h2>
        <ul className="mt-3 space-y-2">
          {integrations.map((integration) => (
            <li key={integration.name} className="flex items-center justify-between text-sm">
              <span className="text-zinc-700">{integration.name}</span>
              <span className={integration.enabled ? "text-emerald-600" : "text-zinc-400"}>
                {integration.enabled ? "настроено" : "не настроено"}
              </span>
            </li>
          ))}
        </ul>
      </section>
      <section className="mt-6 rounded-lg border border-zinc-200 bg-white p-4">
        <h2 className="text-base font-medium text-zinc-500">Учётная запись</h2>
        <p className="mt-3 text-sm text-zinc-700">
          {user.name} · {user.email} · {user.role}
        </p>
      </section>
      {user.role === "admin" && <EnvKeysPanel initialKeys={envKeyRows} />}
      <ShareLinksPanel showOwner={user.role === "admin"} links={shareLinks} />
      <ApiKeysPanel
        showOwner={user.role === "admin"}
        keys={apiKeys.map((key) => ({
          id: key.id,
          name: key.name,
          prefix: key.prefix,
          scopes: key.scopes,
          disabled: key.disabled,
          rateLimit: key.rateLimit,
          lastUsedAt: key.lastUsedAt ? key.lastUsedAt.toISOString() : null,
          createdAt: key.createdAt.toISOString(),
          ownerEmail: key.ownerEmail,
        }))}
      />
      <AcceptancesPanel accepted={accepted} items={ACCEPTANCE_TEXTS} />
    </AppShell>
  );
}
