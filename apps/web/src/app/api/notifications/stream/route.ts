import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/session";
import { getDatabase } from "@/lib/db";
import { withUiApiError } from "@/lib/api-error";

export const dynamic = "force-dynamic";

/**
 * SSE-канал уведомлений (§24): LISTEN/NOTIFY → UI, без polling.
 * Каждый запрос открывает собственный pg-клиент на LISTEN 'notifications'.
 */

async function GETImpl() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const handle = getDatabase();
  const client = await handle.pool.connect();
  let closed = false;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();

      const heartbeat = setInterval(() => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`: keep-alive\n\n`));
        } catch {
          /* client gone */
        }
      }, 25_000);

      client.on("notification", (notification) => {
        if (closed) return;
        const payload = notification.payload ?? "";
        let data: unknown = {};
        try {
          const parsed = JSON.parse(payload);
          if ((parsed.userId ?? null) === user.id) data = parsed;
        } catch {
          data = { raw: payload.slice(0, 500).replace(/[^\x20-\x7E\u0400-\u04FF]/g, "") };
        }
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`));
        } catch {
          /* client gone */
        }
      });
      const setup = client.query("LISTEN notifications").catch(() => {
        clearInterval(heartbeat);
        controller.error(new Error("LISTEN failed"));
      });

      void setup;
    },
    cancel() {
      closed = true;
      void client.release(true);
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

export const GET = withUiApiError("GET /api/notifications/stream", GETImpl);
