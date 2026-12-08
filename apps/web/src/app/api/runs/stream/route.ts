import { NextResponse } from "next/server";
import { listActiveRunProgress } from "@seo/db";
import { getCurrentUser } from "@/lib/session";
import { getDb, withWorkspace } from "@/lib/db";
import { buildRunEventsSignature } from "@/lib/run-events";

export const dynamic = "force-dynamic";

const POLL_MS = 2_000;
const HEARTBEAT_MS = 25_000;

/**
 * SSE-канал прогресса запусков (docs/specs/live-events-sse.md).
 * NOTIFY для runs/jobs нет, поэтому сервер сам опрашивает БД раз в 2 с
 * и шлёт data:-событие только при смене сигнатуры снимка.
 */
export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  let closed = false;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      const send = (payload: unknown) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
        } catch {
          /* client gone */
        }
      };

      heartbeat = setInterval(() => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`: keep-alive\n\n`));
        } catch {
          /* client gone */
        }
      }, HEARTBEAT_MS);

      let lastSignature: string | null = null;
      const tick = async () => {
        if (closed) return;
        try {
          const rows = await withWorkspace(user.workspaceId, () =>
            listActiveRunProgress(getDb(), user.id),
          );
          const signature = buildRunEventsSignature(rows);
          if (signature !== lastSignature) {
            lastSignature = signature;
            send({ runs: rows });
          }
        } catch {
          /* транзиентная ошибка БД — ждём следующий тик */
        }
      };

      timer = setInterval(() => void tick(), POLL_MS);
      void tick();
    },
    cancel() {
      closed = true;
      if (timer) clearInterval(timer);
      if (heartbeat) clearInterval(heartbeat);
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
