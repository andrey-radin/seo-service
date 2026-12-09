import { NextResponse } from "next/server";
import { z } from "zod";
import {
  assertProjectAccess,
  getProjectCredentialSecret,
  getProjectIntegration,
  getProjectRegion,
  listProjectCredentials,
  NotFoundError,
  PROJECT_CREDENTIAL_PROVIDERS,
  revokeProjectCredential,
  saveProjectCredential,
  writeAuditLog,
  type ProjectCredentialProvider,
} from "@seo/db";
import { assertMasterKeyPermissions, loadMasterKey } from "@seo/shared";
import { getDb, withWorkspace, withWorkspaceTransaction } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { serverEnv } from "@/lib/server-env";
import { clientIpFromHeader } from "@/lib/client-ip";
import { buildRegionBinding, testProjectConnection } from "@/lib/project-integrations";
import { withUiApiError } from "@/lib/api-error";

export const dynamic = "force-dynamic";

const providerSchema = z.enum(PROJECT_CREDENTIAL_PROVIDERS);

const bodySchema = z.object({
  provider: providerSchema,
  token: z.string().trim().min(1).max(4000).optional(),
  webmasterHostId: z.string().trim().max(300).optional().nullable(),
  metrikaCounterId: z.string().trim().max(100).optional().nullable(),
  action: z.enum(["save", "revoke"]).default("save"),
});

type RouteContext = { params: Promise<{ projectId: string }> };

function masterKey() {
  const env = serverEnv();
  assertMasterKeyPermissions(env.MASTER_KEY_PATH);
  return loadMasterKey(env.MASTER_KEY_PATH, env.MASTER_KEY_VERSION);
}

async function GETImpl(_request: Request, context: RouteContext) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { projectId } = await context.params;
  const actor = { userId: user.id, workspaceId: user.workspaceId, role: user.role };
  const env = serverEnv();
  try {
    const data = await withWorkspace(user.workspaceId, async () => {
      const db = getDb();
      await assertProjectAccess(db, actor, projectId);
      const [credentials, integration] = await Promise.all([
        listProjectCredentials(db, user.workspaceId, projectId),
        getProjectIntegration(db, user.workspaceId, projectId),
      ]);

      // GAP-04: привязка региона — настройки проекта + справочник /pro/regions.
      // Master key может быть недоступен — не ломаем главную страницу из-за этого.
      let regionBinding: { status: string; region: string | null; regionName: string | null; validated: boolean; availableRegions: Array<{ id: number; name: string }>; reason: string | null } | null = null;
      try {
        const key = loadMasterKey(env.MASTER_KEY_PATH, env.MASTER_KEY_VERSION);
        const regionInfo = await getProjectRegion(db, projectId);
        const saved = await getProjectCredentialSecret(db, key, user.workspaceId, projectId, "yandex_webmaster");
        const token = saved?.token ?? env.YANDEX_WEBMASTER_TOKEN ?? null;
        const hostId = integration?.webmasterHostId ?? env.YANDEX_WEBMASTER_HOST_ID ?? null;
        const card = await buildRegionBinding({ region: regionInfo ?? null, token, hostId });
        regionBinding = {
          status: card.status,
          region: card.region,
          regionName: card.regionName,
          validated: card.validated,
          availableRegions: card.availableRegions,
          reason: card.reason,
        };
      } catch {
        regionBinding = null;
      }

      return {
        providers: PROJECT_CREDENTIAL_PROVIDERS,
        credentials,
        integration,
        regionBinding,
        envFallback: {
          yandex_webmaster: Boolean(env.YANDEX_WEBMASTER_TOKEN),
          yandex_metrika: Boolean(env.METRIKA_OAUTH_TOKEN && env.METRIKA_COUNTER_ID),
        },
      };
    });
    return NextResponse.json(data);
  } catch (error) {
    if (error instanceof NotFoundError) return NextResponse.json({ error: "not_found" }, { status: 404 });
    throw error;
  }
}

async function POSTImpl(request: Request, context: RouteContext) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { projectId } = await context.params;
  const actor = { userId: user.id, workspaceId: user.workspaceId, role: user.role };

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "invalid", issues: parsed.error.issues }, { status: 400 });

  try {
    if (parsed.data.action === "revoke") {
      await withWorkspaceTransaction(user.workspaceId, async () => {
        const db = getDb();
        await assertProjectAccess(db, actor, projectId);
        await revokeProjectCredential(db, user.workspaceId, projectId, parsed.data.provider);
        await writeAuditLog(db, { userId: user.id, action: "integration.revoke", target: `project:${projectId}:${parsed.data.provider}`, ip: clientIpFromHeader(request), meta: {} });
      });
      return NextResponse.json({ ok: true, revoked: parsed.data.provider });
    }

    const token = parsed.data.token;
    if (!token) return NextResponse.json({ error: "token_required" }, { status: 400 });

    const key = masterKey();
    const result = await withWorkspaceTransaction(user.workspaceId, async () => {
      const db = getDb();
      await assertProjectAccess(db, actor, projectId);
      const check = await testProjectConnection(parsed.data.provider, token, {
        webmasterHostId: parsed.data.webmasterHostId ?? null,
        metrikaCounterId: parsed.data.metrikaCounterId ?? null,
      });
      if (check.status !== "ok") return { ok: false as const, check };
      const saved = await saveProjectCredential(db, key, {
        workspaceId: user.workspaceId,
        projectId,
        provider: parsed.data.provider as ProjectCredentialProvider,
        token,
        status: "valid",
        integrationStatus: "ok",
        lastCheckedAt: new Date(),
        webmasterHostId: check.webmasterHostId ?? parsed.data.webmasterHostId ?? null,
        metrikaCounterId: check.metrikaCounterId ?? parsed.data.metrikaCounterId ?? null,
      });
      await writeAuditLog(db, { userId: user.id, action: "integration.save", target: `project:${projectId}:${parsed.data.provider}`, ip: clientIpFromHeader(request), meta: { status: check.status } });
      return { ok: true as const, check, saved };
    });

    if (!result.ok) return NextResponse.json({ ok: false, ...result.check }, { status: 200 });
    return NextResponse.json({ ok: true, ...result.check, credential: result.saved });
  } catch (error) {
    if (error instanceof NotFoundError) return NextResponse.json({ error: "not_found" }, { status: 404 });
    const message = error instanceof Error ? error.message : "unknown";
    if (/master key|MASTER_KEY/i.test(message)) return NextResponse.json({ error: "master_key_unavailable" }, { status: 500 });
    return NextResponse.json({ error: "internal", detail: message }, { status: 500 });
  }
}

export const GET = withUiApiError("GET /api/projects/[projectId]/integrations", GETImpl);
export const POST = withUiApiError("POST /api/projects/[projectId]/integrations", POSTImpl);
