import Link from "next/link";
import { requireUser } from "@/lib/session";
import { hasCloudSearchKey } from "@seo/shared";
import { serverEnv } from "@/lib/server-env";
import { listApiKeys } from "@seo/db";
import { getDb, withWorkspace } from "@/lib/db";
import AppShell from "@/components/app-shell";
import ApiKeysPanel from "@/components/api-keys-panel";
import EnvKeysPanel, { type EnvKeyView } from "@/components/env-keys-panel";

export const dynamic = "force-dynamic";

/** Настройки: статус окружения, интеграций и учётная запись (без секретов). */
export default async function SettingsPage() {
  const user = await requireUser();
  const env = serverEnv();
  const apiKeys = user.role === "admin"
    ? await withWorkspace(user.workspaceId, () =>
        listApiKeys(getDb(), { workspaceId: user.workspaceId }),
      )
    : [];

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
        <h2 className="text-base font-medium text-zinc-500">Текущие параметры системы</h2>
        <p className="mt-1 text-xs text-zinc-400">
          Фактические значения с учётом .env и defaults. Изменяются только в конфигурации сервера.
        </p>
        <div className="mt-3 grid grid-cols-1 gap-x-8 gap-y-2 text-sm sm:grid-cols-2">
          <div className="flex justify-between gap-4"><span className="text-zinc-600">APP_URL</span><span className="text-zinc-800">{env.APP_URL}</span></div>
          <div className="flex justify-between gap-4"><span className="text-zinc-600">Краулер: глубина / таймаут / лимит</span><span className="text-zinc-800">{env.CRAWL_MAX_DEPTH} / {Math.round(env.CRAWL_TIMEOUT_MS / 1000)} с / {Math.round(env.CRAWL_MAX_BYTES / 1024 / 1024)} МБ</span></div>
          <div className="flex justify-between gap-4"><span className="text-zinc-600">Параллельность: crawl / llm / reports</span><span className="text-zinc-800">{env.CONCURRENCY_CRAWL} / {env.CONCURRENCY_LLM} / {env.CONCURRENCY_REPORTS}</span></div>
          <div className="flex justify-between gap-4"><span className="text-zinc-600">SERP / нейро: параллельность на движок</span><span className="text-zinc-800">{env.CONCURRENCY_SERP_PER_ENGINE} / {env.CONCURRENCY_NEURO_PER_ENGINE}</span></div>
          <div className="flex justify-between gap-4"><span className="text-zinc-600">Браузерные сессии (макс)</span><span className="text-zinc-800">{env.BROWSER_SESSIONS_MAX}</span></div>
          <div className="flex justify-between gap-4"><span className="text-zinc-600">LLM: таймаут / месячный бюджет</span><span className="text-zinc-800">{Math.round(env.LLM_TIMEOUT_MS / 1000)} с / ${env.LLM_MONTHLY_BUDGET_USD}</span></div>
          <div className="flex justify-between gap-4"><span className="text-zinc-600">User-Agent краулера</span><span className="text-zinc-800">{env.CRAWL_USER_AGENT}</span></div>
          <div className="flex justify-between gap-4"><span className="text-zinc-600">Ключ шифрования (master key)</span><span className="text-zinc-800">{env.MASTER_KEY_PATH} v{env.MASTER_KEY_VERSION}</span></div>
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
      {user.role === "admin" && (
        <section className="mt-6 rounded-lg border border-emerald-200 bg-emerald-50 p-4">
          <h2 className="text-base font-medium text-emerald-900">LLM: несколько моделей</h2>
          <p className="mt-1 text-sm text-emerald-800">Можно назначить умную модель для сложных задач и простую для метатегов/тем, а затем переопределить любую задачу отдельно.</p>
          <Link href="/admin/llm" className="mt-3 inline-block text-sm font-medium text-emerald-800 hover:underline">Настройки LLM и моделей по задачам →</Link>
        </section>
      )}
      <section className="mt-6 rounded-lg border border-zinc-200 bg-white p-4">
        <h2 className="text-base font-medium text-zinc-500">Учётная запись</h2>
        <p className="mt-3 text-sm text-zinc-700">
          {user.name} · {user.email} · {user.role}
        </p>
      </section>
      {user.role === "admin" && <EnvKeysPanel initialKeys={envKeyRows} />}
      {user.role === "admin" && (
        <ApiKeysPanel
          showOwner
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
      )}
    </AppShell>
  );
}
