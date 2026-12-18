import type { NotificationInput } from "@seo/db";
import type { DomainStore } from "./store";
import type { JobContext } from "./types";

/**
 * Уведомление инициатору текущего run. Ошибка уведомления не должна ронять
 * основную джобу — она логируется, а результат остаётся.
 */
export async function emitRunNotification(
  ctx: JobContext,
  store: DomainStore,
  input: Omit<NotificationInput, "userId">,
): Promise<void> {
  try {
    const run = await ctx.queue.getRun(ctx.job.runId);
    if (!run?.initiatedBy) return;
    await store.emitNotification({
      ...input,
      userId: run.initiatedBy,
      projectId: input.projectId ?? run.projectId ?? null,
    });
  } catch (error) {
    ctx.log.warn("run notification failed", {
      runId: ctx.job.runId,
      kind: input.kind,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
