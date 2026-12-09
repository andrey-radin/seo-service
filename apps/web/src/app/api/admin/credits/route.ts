import { NextResponse } from "next/server";
import { z } from "zod";
import {
  listCreditsByWorkspace,
  listCreditLedger,
  listToolCosts,
  mskDate,
  setUserDailyLimit,
  writeAuditLog,
} from "@seo/db";
import { getDb, withWorkspace } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { clientIpFromHeader } from "@/lib/client-ip";
import { withUiApiError } from "@/lib/api-error";

export const dynamic = "force-dynamic";

/**
 * §25 «Credits»: дневные лимиты и история операций кредитов.
 *
 * Только `admin`. Показываем реальные суммы из `credits`/`credit_ledger`/
 * `tool_costs`, ничего не выдумываем: у кого нет строки на дату — так и пишем.
 * Изменение лимита — отдельная операция, она пишется в audit_log.
 */

const bodySchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("limit"),
    userId: z.string().uuid(),
    dailyLimit: z.number().min(0),
  }),
]);

async function GETImpl(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (user.role !== "admin") return NextResponse.json({ error: "forbidden" }, { status: 403 });

  const url = new URL(request.url);
  const userId = url.searchParams.get("userId");
  const today = mskDate();

  const [credits, ledger, costs] = await withWorkspace(user.workspaceId, async () => {
    const db = getDb();
    const credits = await listCreditsByWorkspace(db, user.workspaceId, today);
    const ledger = await listCreditLedger(db, { userId: userId ?? undefined, limit: 200 });
    const costs = await listToolCosts(db);
    return [credits, ledger, costs] as const;
  });

  return NextResponse.json({ date: today, credits, ledger, costs });
}

async function POSTImpl(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (user.role !== "admin") return NextResponse.json({ error: "forbidden" }, { status: 403 });

  const parsed = bodySchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid", issues: parsed.error.issues },
      { status: 400 },
    );
  }

  const ip = clientIpFromHeader(request);

  try {
    const { userId, dailyLimit } = parsed.data;
    await withWorkspace(user.workspaceId, async () => {
      const db = getDb();
      await setUserDailyLimit(db, { userId, date: mskDate(), dailyLimit });
      await writeAuditLog(db, {
        userId: user.id,
        action: "admin.credits.limit",
        target: `user:${userId}`,
        ip,
        meta: { dailyLimit },
      });
    });
    return NextResponse.json({ ok: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    return NextResponse.json({ error: "internal", detail: message }, { status: 500 });
  }
}

export const GET = withUiApiError("GET /api/admin/credits", GETImpl);
export const POST = withUiApiError("POST /api/admin/credits", POSTImpl);
