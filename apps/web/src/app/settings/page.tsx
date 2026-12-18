import Link from "next/link";
import type { Route } from "next";
import { requireUser } from "@/lib/session";
import { hasCloudSearchKey } from "@seo/shared";
import { serverEnv } from "@/lib/server-env";
import AppShell from "@/components/app-shell";
import EnvKeysPanel, { type EnvKeyView } from "@/components/env-keys-panel";

export const dynamic = "force-dynamic";

/** Настройки: статус окружения, интеграций и учётная запись (без секретов). */
export default async function SettingsPage() {
  const user = await requireUser();
  const env = serverEnv();

  const gscRefreshReady = Boolean(
    env.GSC_REFRESH_TOKEN && env.GOOGLE_OAUTH_CLIENT_ID && env.GOOGLE_OAUTH_CLIENT_SECRET,
  );
  const integrations = [
    { name: "Yandex Search API (cloud)", enabled: hasCloudSearchKey(env) },
    { name: "Yandex Cloud Wordstat", enabled: Boolean(env.YANDEX_CLOUD_WORDSTAT_API_KEY && env.YANDEX_CLOUD_WORDSTAT_FOLDER_ID) },
    { name: "Google PSI", enabled: Boolean(env.GOOGLE_PSI_API_KEY) },
    { name: "Google Search Console (OAuth)", enabled: Boolean(env.GSC_SITE_URL && (env.GSC_ACCESS_TOKEN || gscRefreshReady)) },
    { name: "Уведомления: Telegram", enabled: Boolean(env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID) },
    { name: "Уведомления: email (SMTP)", enabled: Boolean(env.SMTP_HOST && env.SMTP_TO && (env.SMTP_FROM || env.SMTP_USER)) },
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
        { name: "GSC_REFRESH_TOKEN", description: "GSC refresh-токен (автообновление)", configured: Boolean(env.GSC_REFRESH_TOKEN), masked: null },
        { name: "GSC_SITE_URL", description: "GSC property", configured: Boolean(env.GSC_SITE_URL), masked: null },
        { name: "GOOGLE_OAUTH_CLIENT_ID", description: "Google OAuth client ID", configured: Boolean(env.GOOGLE_OAUTH_CLIENT_ID), masked: null },
        { name: "GOOGLE_OAUTH_CLIENT_SECRET", description: "Google OAuth client secret", configured: Boolean(env.GOOGLE_OAUTH_CLIENT_SECRET), masked: null },
        { name: "INDEXNOW_KEY", description: "Ключ IndexNow", configured: Boolean(env.INDEXNOW_KEY), masked: null },
        { name: "LLM_API_KEY", description: "Ключ LLM-провайдера", configured: Boolean(env.LLM_API_KEY), masked: null },
        { name: "LLM_BASE_URL", description: "Базовый URL LLM", configured: Boolean(env.LLM_BASE_URL), masked: null },
        { name: "LLM_MODEL", description: "Модель LLM", configured: Boolean(env.LLM_MODEL), masked: null },
        { name: "TELEGRAM_BOT_TOKEN", description: "Токен Telegram-бота", configured: Boolean(env.TELEGRAM_BOT_TOKEN), masked: null },
        { name: "TELEGRAM_CHAT_ID", description: "Чат Telegram", configured: Boolean(env.TELEGRAM_CHAT_ID), masked: null },
        { name: "SMTP_HOST", description: "SMTP-хост", configured: Boolean(env.SMTP_HOST), masked: null },
        { name: "SMTP_PORT", description: "SMTP-порт", configured: Boolean(env.SMTP_PORT), masked: null },
        { name: "SMTP_SECURE", description: "SMTP TLS (465)", configured: Boolean(env.SMTP_SECURE), masked: null },
        { name: "SMTP_USER", description: "SMTP-логин", configured: Boolean(env.SMTP_USER), masked: null },
        { name: "SMTP_PASS", description: "SMTP-пароль", configured: Boolean(env.SMTP_PASS), masked: null },
        { name: "SMTP_FROM", description: "Отправитель email", configured: Boolean(env.SMTP_FROM), masked: null },
        { name: "SMTP_TO", description: "Получатели email", configured: Boolean(env.SMTP_TO), masked: null },
      ].map((row) => ({ ...row, masked: row.configured ? "••••••" : null }))
    : [];

  return (
    <AppShell>
      <h1 className="text-2xl font-semibold tracking-tight text-foreground">Настройки</h1>
      <section className="mt-6 rounded-lg border border-border bg-card p-4">
        <h2 className="text-base font-medium text-muted-foreground">Текущие параметры системы</h2>
        <p className="mt-1 text-xs text-muted-foreground">
          Фактические значения с учётом .env и defaults. Изменяются только в конфигурации сервера.
        </p>
        <div className="mt-3 grid grid-cols-1 gap-x-8 gap-y-2 text-sm sm:grid-cols-2">
          <div className="flex justify-between gap-4"><span className="text-muted-foreground">APP_URL</span><span className="text-foreground/90">{env.APP_URL}</span></div>
          <div className="flex justify-between gap-4"><span className="text-muted-foreground">Краулер: глубина / таймаут / лимит</span><span className="text-foreground/90">{env.CRAWL_MAX_DEPTH} / {Math.round(env.CRAWL_TIMEOUT_MS / 1000)} с / {Math.round(env.CRAWL_MAX_BYTES / 1024 / 1024)} МБ</span></div>
          <div className="flex justify-between gap-4"><span className="text-muted-foreground">Параллельность: crawl / llm / reports</span><span className="text-foreground/90">{env.CONCURRENCY_CRAWL} / {env.CONCURRENCY_LLM} / {env.CONCURRENCY_REPORTS}</span></div>
          <div className="flex justify-between gap-4"><span className="text-muted-foreground">SERP / нейро: параллельность на движок</span><span className="text-foreground/90">{env.CONCURRENCY_SERP_PER_ENGINE} / {env.CONCURRENCY_NEURO_PER_ENGINE}</span></div>
          <div className="flex justify-between gap-4"><span className="text-muted-foreground">Браузерные сессии (макс)</span><span className="text-foreground/90">{env.BROWSER_SESSIONS_MAX}</span></div>
          <div className="flex justify-between gap-4"><span className="text-muted-foreground">LLM: таймаут / месячный бюджет</span><span className="text-foreground/90">{Math.round(env.LLM_TIMEOUT_MS / 1000)} с / ${env.LLM_MONTHLY_BUDGET_USD}</span></div>
          <div className="flex justify-between gap-4"><span className="text-muted-foreground">User-Agent краулера</span><span className="text-foreground/90">{env.CRAWL_USER_AGENT}</span></div>
          <div className="flex justify-between gap-4"><span className="text-muted-foreground">Ключ шифрования (master key)</span><span className="text-foreground/90">{env.MASTER_KEY_PATH} v{env.MASTER_KEY_VERSION}</span></div>
        </div>
      </section>
      <section className="mt-6 rounded-lg border border-border bg-card p-4">
        <h2 className="text-base font-medium text-muted-foreground">Интеграции</h2>
        <ul className="mt-3 space-y-2">
          {integrations.map((integration) => (
            <li key={integration.name} className="flex items-center justify-between text-sm">
              <span className="text-foreground/80">{integration.name}</span>
              <span className={integration.enabled ? "text-success" : "text-muted-foreground"}>
                {integration.enabled ? "настроено" : "не настроено"}
              </span>
            </li>
          ))}
        </ul>
      </section>
      {user.role === "admin" && (
        <section className="mt-6 rounded-lg border border-success/30 bg-success/10 p-4">
          <h2 className="text-base font-medium text-success">LLM: несколько моделей</h2>
          <p className="mt-1 text-sm text-success">Можно назначить умную модель для сложных задач и простую для метатегов/тем, а затем переопределить любую задачу отдельно.</p>
          <Link href="/admin/llm" className="mt-3 inline-block text-sm font-medium text-success hover:underline">Настройки LLM и моделей по задачам →</Link>
        </section>
      )}
      <section className="mt-6 rounded-lg border border-border bg-card p-4">
        <h2 className="text-base font-medium text-muted-foreground">Учётная запись</h2>
        <p className="mt-3 text-sm text-foreground/80">
          {user.name} · {user.email} · {user.role}
        </p>
        <Link href={"/change-password" as Route} className="mt-3 inline-block text-sm font-medium text-success hover:underline">
          Изменить пароль →
        </Link>
      </section>
      {user.role === "admin" && <EnvKeysPanel initialKeys={envKeyRows} />}
      <section className="mt-6 rounded-lg border border-border bg-card p-4">
        <h2 className="text-base font-medium text-muted-foreground">Доступ для интеграций</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          API-ключи и MCP-подключение для скриптов и AI-агентов.
        </p>
        <Link href={"/integrations" as Route} className="mt-3 inline-block text-sm font-medium text-success hover:underline">
          Открыть API и MCP →
        </Link>
      </section>
    </AppShell>
  );
}
