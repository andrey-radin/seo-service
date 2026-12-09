import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { emitNotification, listAdminUsers } from "@seo/db";
import { getDb, withSystem, withWorkspace } from "@/lib/db";
import { serverEnv } from "@/lib/server-env";
import { withUiApiError } from "@/lib/api-error";

export const dynamic = "force-dynamic";

const alertSchema = z.object({
  kind: z.string().trim().min(1).max(80).regex(/^[a-z0-9_.:-]+$/i),
  severity: z.enum(["info", "warning", "critical"]),
  message: z.string().trim().min(1).max(2_000),
}).strict();

function json(data: unknown, status: number): Response {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

function secretMatches(provided: string | null, expected: string): boolean {
  if (!provided || !expected) return false;
  const left = Buffer.from(provided);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

async function POSTImpl(request: Request): Promise<Response> {
  const env = serverEnv();
  if (!secretMatches(request.headers.get("X-Internal-Secret"), env.INTERNAL_WEBHOOK_SECRET ?? "")) {
    return json({ error: "unauthorized" }, 401);
  }
  const parsed = alertSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  const admins = await withSystem(() => listAdminUsers(getDb()));
  let delivered = 0;
  for (const admin of admins) {
    await withWorkspace(admin.workspaceId, async () => {
      const notification = await emitNotification(getDb(), {
        userId: admin.id,
        kind: parsed.data.kind,
        severity: parsed.data.severity,
        titleRu: parsed.data.kind,
        bodyRu: parsed.data.message,
        actionRequired: parsed.data.severity === "critical",
        deliveryDedupeKey: `${parsed.data.kind}:${new Date().toISOString().slice(0, 13)}`,
      });
      if (notification) delivered += 1;
    });
  }
  return json({ accepted: true, delivered }, 202);
}

export const POST = withUiApiError("POST /api/internal/alerts", POSTImpl);
