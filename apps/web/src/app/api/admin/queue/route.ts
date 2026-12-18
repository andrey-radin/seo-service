import { NextResponse } from "next/server";
import { z } from "zod";
import {
  CreditsExhaustedError,
  EnqueueValidationError,
  discardJob,
  getJobRunIdForBroker,
  getRunWorkspaceIdForBroker,
  listAdminJobs,
  retryDeadJob,
  writeAuditLog,
} from "@seo/db";
import { getDb, withSystem, withWorkspace, withWorkspaceTransaction } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { clientIpFromHeader } from "@/lib/client-ip";
import { withUiApiError } from "@/lib/api-error";

export const dynamic = "force-dynamic";

/**
 * §25 «Queue»: очередь заданий и DLQ.
 *
 * Только `admin`. Операции:
 * - retry: вернуть «мёртвое» (dead) задание в очередь (сброс повторов);
 * - discard: отменить queued/paused задание (cancelled).
 * Каждая операция пишется в audit_log. Секретов в payload нет — их там и не
 * должно быть (в payload ссылки/смета, а не ключи).
 */

const bodySchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("retry"), jobId: z.string().uuid() }),
  z.object({ action: z.literal("discard"), jobId: z.string().uuid() }),
]);

async function GETImpl(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (user.role !== "admin") return NextResponse.json({ error: "forbidden" }, { status: 403 });

  const url = new URL(request.url);
  const status = url.searchParams.get("status") ?? undefined;

  const { jobs, archive } = await withWorkspace(user.workspaceId, () =>
    listAdminJobs(getDb(), { workspaceId: user.workspaceId, status })
  );

  return NextResponse.json({
    jobs: jobs.map((job) => ({
      ...job,
      createdAt: job.createdAt.toISOString(),
      updatedAt: job.updatedAt.toISOString(),
    })),
    archive: archive.map((row) => ({
      ...row,
      archivedAt: row.archivedAt.toISOString(),
    })),
  });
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
    const { action, jobId } = parsed.data;
    const owner = await withSystem(async () => {
      const db = getDb();
      const runId = await getJobRunIdForBroker(db, jobId);
      if (!runId) return null;
      const workspaceId = await getRunWorkspaceIdForBroker(db, runId);
      return workspaceId ? { runId, workspaceId } : null;
    });
    if (!owner) {
      return NextResponse.json({ error: "Задание не найдено." }, { status: 409 });
    }
    if (owner.workspaceId !== user.workspaceId) {
      return NextResponse.json({ error: "forbidden" }, { status: 403 });
    }

    return await withWorkspaceTransaction(user.workspaceId, async () => {
      const db = getDb();
      if (action === "retry") {
        const ok = await retryDeadJob(db, jobId);
        if (!ok) {
          return NextResponse.json(
            { error: "Задание не в статусе «мёртвое» (DLQ) или не найдено. В очередь возвращаются только мёртвые задания." },
            { status: 409 },
          );
        }
        await writeAuditLog(db, {
          userId: user.id,
          action: "admin.queue.retry",
          target: `job:${jobId}`,
          ip,
        });
        return NextResponse.json({ ok: true });
      }

      const ok = await discardJob(db, jobId);
      if (!ok) {
        return NextResponse.json(
          { error: "Задание выполняется или уже завершено: его нельзя отменить без остановки воркера." },
          { status: 409 },
        );
      }
      await writeAuditLog(db, {
        userId: user.id,
        action: "admin.queue.discard",
        target: `job:${jobId}`,
        ip,
      });
      return NextResponse.json({ ok: true });
    });
  } catch (error) {
    if (error instanceof EnqueueValidationError || error instanceof CreditsExhaustedError) {
      return NextResponse.json({ error: error.message }, { status: 409 });
    }
    return NextResponse.json({ error: "internal" }, { status: 500 });
  }
}

export const GET = withUiApiError("GET /api/admin/queue", GETImpl);
export const POST = withUiApiError("POST /api/admin/queue", POSTImpl);
