import { getDb, withWorkspace } from "@/lib/db";
import { requireAdmin } from "@/lib/session";
import { eq } from "drizzle-orm";
import { credentials, listSessions } from "@seo/db";
import { IntegrationsAdminPanel } from "@/components/integrations-admin-panel";

export const dynamic = "force-dynamic";

/**
 * §25 «Integrations»: учётные записи интеграций (маскированные) и
 * браузерные сессии. Создание/обновление сессий — через API /api/admin/integrations.
 */
export default async function AdminIntegrationsPage() {
  const user = await requireAdmin();
  const [creds, sessions] = await withWorkspace(user.workspaceId, async () => {
    const db = getDb();
    const creds = await db
      .select({
        id: credentials.id,
        scope: credentials.scope,
        provider: credentials.provider,
        kind: credentials.kind,
        status: credentials.status,
        lastCheckedAt: credentials.lastCheckedAt,
        createdAt: credentials.createdAt,
        projectId: credentials.projectId,
      })
      .from(credentials)
      .where(eq(credentials.workspaceId, user.workspaceId))
      .orderBy(credentials.provider, credentials.createdAt);
    const sessions = await listSessions(db);
    return [creds, sessions] as const;
  });

  return (
    <IntegrationsAdminPanel
      initialCredentials={creds.map((row) => ({
        id: row.id,
        scope: row.scope as CredentialScope,
        provider: row.provider,
        kind: row.kind as CredentialKind,
        status: row.status as CredentialStatus,
        lastCheckedAt: row.lastCheckedAt ? row.lastCheckedAt.toISOString() : null,
        createdAt: row.createdAt.toISOString(),
        projectId: row.projectId,
      }))}
      initialSessions={sessions.map((row) => ({
        id: row.id,
        purpose: row.purpose,
        engine: row.engine,
        projectId: row.projectId,
        status: row.status,
        profilePath: row.profilePath,
        lastSuccessAt: row.lastSuccessAt ? row.lastSuccessAt.toISOString() : null,
        lastError: row.lastError,
        volumeEncrypted: row.volumeEncrypted,
        createdAt: row.createdAt.toISOString(),
      }))}
    />
  );
}

type CredentialScope = "workspace" | "project";
type CredentialKind = "oauth" | "static";
type CredentialStatus = "valid" | "expired" | "revoked" | "unknown";
