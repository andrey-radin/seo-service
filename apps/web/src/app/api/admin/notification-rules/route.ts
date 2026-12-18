import { NextResponse } from "next/server";
import { z } from "zod";
import { setNotificationRuleEnabled, writeAuditLog } from "@seo/db";
import { getDb, withWorkspace } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { clientIpFromHeader } from "@/lib/client-ip";
import { withUiApiError } from "@/lib/api-error";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  kind: z.string().trim().min(1).max(128),
  enabled: z.boolean(),
}).strict();

/** PATCH /api/admin/notification-rules: включить/выключить правило по kind. */
async function PATCHImpl(request: Request) {
  const user = await getCurrentUser();
  if (!user || user.role !== "admin") {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "invalid" }, { status: 400 });

  const updated = await withWorkspace(user.workspaceId, async () => {
    const db = getDb();
    const ok = await setNotificationRuleEnabled(db, user.workspaceId, parsed.data.kind, parsed.data.enabled);
    if (ok) {
      await writeAuditLog(db, {
        userId: user.id,
        action: "admin.notification_rule.update",
        target: parsed.data.kind,
        ip: clientIpFromHeader(request),
        meta: { enabled: parsed.data.enabled },
      });
    }
    return ok;
  });

  if (!updated) return NextResponse.json({ error: "Правило не найдено" }, { status: 404 });
  return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
}

export const PATCH = withUiApiError("PATCH /api/admin/notification-rules", PATCHImpl);
