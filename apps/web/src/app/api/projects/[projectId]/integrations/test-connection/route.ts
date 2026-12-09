import { NextResponse } from "next/server";
import { z } from "zod";
import {
  assertProjectAccess,
  getProjectCredentialSecret,
  getProjectIntegration,
  NotFoundError,
  PROJECT_CREDENTIAL_PROVIDERS,
  type ProjectCredentialProvider,
  writeAuditLog,
} from "@seo/db";
import { assertMasterKeyPermissions, loadMasterKey } from "@seo/shared";
import { getDb, withWorkspace } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { serverEnv } from "@/lib/server-env";
import { clientIpFromHeader } from "@/lib/client-ip";
import { testProjectConnection } from "@/lib/project-integrations";
import { withUiApiError } from "@/lib/api-error";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  provider: z.enum(PROJECT_CREDENTIAL_PROVIDERS),
  token: z.string().trim().min(1).max(4000).optional(),
  webmasterHostId: z.string().trim().max(300).optional().nullable(),
  metrikaCounterId: z.string().trim().max(100).optional().nullable(),
});

type RouteContext = { params: Promise<{ projectId: string }> };

function masterKey() {
  const env = serverEnv();
  assertMasterKeyPermissions(env.MASTER_KEY_PATH);
  return loadMasterKey(env.MASTER_KEY_PATH, env.MASTER_KEY_VERSION);
}

async function POSTImpl(request: Request, context: RouteContext) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { projectId } = await context.params;
  const actor = { userId: user.id, workspaceId: user.workspaceId, role: user.role };
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "invalid", issues: parsed.error.issues }, { status: 400 });

  const env = serverEnv();
  try {
    const provider = parsed.data.provider as ProjectCredentialProvider;
    const result = await withWorkspace(user.workspaceId, async () => {
      const db = getDb();
      await assertProjectAccess(db, actor, projectId);
      const integration = await getProjectIntegration(db, user.workspaceId, projectId);

      let token = parsed.data.token ?? "";
      if (!token && !parsed.data.token) {
        // сначала per-project сохранённый токен; затем существующий env fallback
        try {
          const saved = await getProjectCredentialSecret(db, masterKey(), user.workspaceId, projectId, provider);
          token = saved?.token ?? "";
        } catch { token = ""; }
      }
      if (!token) {
        token = provider === "yandex_webmaster"
          ? (env.YANDEX_WEBMASTER_TOKEN ?? "")
          : (env.METRIKA_OAUTH_TOKEN ?? "");
      }

      const webmasterHostId = parsed.data.webmasterHostId ?? integration?.webmasterHostId ?? (provider === "yandex_webmaster" ? env.YANDEX_WEBMASTER_HOST_ID ?? null : null);
      const metrikaCounterId = parsed.data.metrikaCounterId ?? integration?.metrikaCounterId ?? (provider === "yandex_metrika" ? env.METRIKA_COUNTER_ID ?? null : null);

      const check = await testProjectConnection(provider, token, { webmasterHostId, metrikaCounterId });
      await writeAuditLog(db, { userId: user.id, action: "integration.test", target: `project:${projectId}:${provider}`, ip: clientIpFromHeader(request), meta: { status: check.status } });
      return check;
    });

    return NextResponse.json({ ok: result.status === "ok", ...result });
  } catch (error) {
    if (error instanceof NotFoundError) return NextResponse.json({ error: "not_found" }, { status: 404 });
    const message = error instanceof Error ? error.message : "unknown";
    return NextResponse.json({ error: "internal", detail: message }, { status: 500 });
  }
}

export const POST = withUiApiError("POST /api/projects/[projectId]/integrations/test-connection", POSTImpl);
