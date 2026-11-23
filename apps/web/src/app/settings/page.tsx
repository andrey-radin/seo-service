import { requireUser } from "@/lib/session";
import { serverEnv } from "@/lib/server-env";
import { listAcceptances, listApiKeys, listShareLinks } from "@seo/db";
import { getDb } from "@/lib/db";
import { ACCEPTANCE_TEXTS } from "@/lib/acceptances";
import AppShell from "@/components/app-shell";
import AcceptancesPanel from "@/components/acceptances-panel";
import ApiKeysPanel from "@/components/api-keys-panel";
import ShareLinksPanel from "@/components/share-links-panel";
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
    { name: "Yandex Cloud Search API", enabled: Boolean(env.YANDEX_CLOUD_SEARCH_API_KEY && env.YANDEX_CLOUD_SEARCH_FOLDER_ID) },
    { name: "Yandex Cloud Wordstat", enabled: Boolean(env.YANDEX_CLOUD_WORDSTAT_API_KEY && env.YANDEX_CLOUD_WORDSTAT_FOLDER_ID) },
    { name: "Google PSI", enabled: Boolean(env.GOOGLE_PSI_API_KEY) },
    { name: "OpenCode GO", enabled: Boolean(env.OPENCODE_GO_BASE_URL) },
  ];

  return (
    <AppShell>
      <h1 className="text-xl font-semibold text-zinc-900">Настройки</h1>
      <section className="mt-6 rounded-lg border border-zinc-200 bg-white p-4">
        <h2 className="text-sm font-medium text-zinc-500">Интеграции</h2>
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
        <h2 className="text-sm font-medium text-zinc-500">Учётная запись</h2>
        <p className="mt-3 text-sm text-zinc-700">
          {user.name} · {user.email} · {user.role}
        </p>
      </section>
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
