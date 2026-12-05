import { listApiKeys } from "@seo/db";
import AppShell from "@/components/app-shell";
import ApiKeysPanel from "@/components/api-keys-panel";
import { getDb, withWorkspace } from "@/lib/db";
import { requireUser } from "@/lib/session";
import { serverEnv } from "@/lib/server-env";

export const dynamic = "force-dynamic";

/** API-ключи и MCP-доступ: единая точка для интеграций и агентов. */
export default async function IntegrationsPage() {
  const user = await requireUser();
  const env = serverEnv();
  const apiKeys = user.role === "admin"
    ? await withWorkspace(user.workspaceId, () =>
        listApiKeys(getDb(), { workspaceId: user.workspaceId }),
      )
    : [];
  const mcpUrl = `${env.APP_URL.replace(/\/$/, "")}/api/mcp`;

  return (
    <AppShell>
      <h1 className="text-xl font-semibold text-zinc-900">API и MCP</h1>
      <p className="mt-1 text-sm text-zinc-600">
        Доступ к данным проекта для скриптов, BI и AI-агентов. Для ручной работы в интерфейсе ключи не нужны.
      </p>

      <section className="mt-6 rounded-lg border border-zinc-200 bg-white p-4">
        <h2 className="text-base font-medium text-zinc-700">MCP-сервер</h2>
        <p className="mt-2 text-sm text-zinc-600">
          Подключите AI-агента (Claude, Cursor и др.) к SEO-данным по протоколу MCP.
          Эндпоинт: <code className="rounded bg-zinc-100 px-1.5 py-0.5 text-xs">{mcpUrl}</code>
        </p>
        <p className="mt-2 text-sm text-zinc-600">
          Авторизация — тем же ключом <code className="rounded bg-zinc-100 px-1.5 py-0.5 text-xs">seo_…</code>, что и REST API:
        </p>
        <pre className="mt-2 overflow-x-auto rounded-md bg-zinc-900 p-3 text-xs text-zinc-100">{`{
  "mcpServers": {
    "seo-center": {
      "url": "${mcpUrl}",
      "headers": { "Authorization": "Bearer seo_ваш_ключ" }
    }
  }
}`}</pre>
        <p className="mt-2 text-xs text-zinc-500">
          Доступ ограничен scope ключа (read) и его лимитом запросов в минуту. Проект указывается в аргументах инструментов.
        </p>
      </section>

      {user.role === "admin" ? (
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
      ) : (
        <section className="mt-6 rounded-lg border border-zinc-200 bg-white p-4 text-sm text-zinc-600">
          API-ключи создаёт администратор рабочего пространства.
        </section>
      )}
    </AppShell>
  );
}
