import { z } from "zod";
import type { NotificationOutboxRow } from "@seo/db";
import { PermanentNotificationError } from "@seo/db";
import type { FetchLike } from "@seo/integrations";
import type { Env } from "@seo/shared";
import { parseRecipients, sendSmtpMail, type SmtpMessageInput } from "./smtp";
import { sendTelegramMessage } from "./telegram";

/**
 * Диспетчер outbox: события публикации идут в UI-адаптер, `notification.telegram`
 * и `notification.smtp` — во внешние каналы. Не настроенный канал пропускается
 * (ack без ошибки), permanent-ошибки уходят в failed, временные — в retry.
 */

const notificationPayloadSchema = z.object({
  notificationId: z.string().uuid(),
  projectId: z.string().uuid().nullable(),
  kind: z.string().min(1).max(128),
  severity: z.enum(["info", "warning", "critical"]),
  titleRu: z.string().min(1).max(1_000),
  bodyRu: z.string().max(4_000),
  entityType: z.string().max(64).nullable(),
  entityId: z.string().max(128).nullable(),
  actionRequired: z.boolean(),
  createdAt: z.string().optional(),
}).strict();

export type NotificationChannelPayload = z.infer<typeof notificationPayloadSchema>;

export type ChannelEnv = Pick<
  Env,
  | "TELEGRAM_BOT_TOKEN"
  | "TELEGRAM_CHAT_ID"
  | "SMTP_HOST"
  | "SMTP_PORT"
  | "SMTP_SECURE"
  | "SMTP_USER"
  | "SMTP_PASS"
  | "SMTP_FROM"
  | "SMTP_TO"
  | "APP_URL"
>;

export interface OutboxChannelDispatcherDeps {
  deliverPublication: (
    event: NotificationOutboxRow,
    context: { signal: AbortSignal },
  ) => Promise<unknown>;
  env: ChannelEnv;
  fetchImpl?: FetchLike;
  sendMail?: (input: SmtpMessageInput) => Promise<{ ok: true } | { ok: false; error: string; permanent: boolean }>;
  now?: () => Date;
}

export function formatNotificationText(
  payload: NotificationChannelPayload,
  appUrl?: string,
): string {
  const severity = payload.severity === "critical" ? "[critical]" : payload.severity === "warning" ? "[warning]" : "[info]";
  const lines = [`${severity} ${payload.titleRu}`];
  if (payload.bodyRu.trim()) lines.push(payload.bodyRu.trim());
  if (appUrl && payload.projectId) {
    lines.push(`${appUrl.replace(/\/+$/, "")}/projects/${payload.projectId}`);
  }
  return lines.join("\n").slice(0, 3_800);
}

export function createOutboxChannelDispatcher(
  deps: OutboxChannelDispatcherDeps,
): (event: NotificationOutboxRow, context: { signal: AbortSignal }) => Promise<void> {
  const sendMail = deps.sendMail ?? sendSmtpMail;
  return async (event, context) => {
    if (event.aggregateType === "publication") {
      await deps.deliverPublication(event, context);
      return;
    }
    if (!event.eventType.startsWith("notification.")) {
      throw new PermanentNotificationError("Unsupported outbox event type for channel dispatcher");
    }
    const channel = event.eventType.slice("notification.".length);
    const parsed = notificationPayloadSchema.safeParse(event.payload);
    if (!parsed.success) {
      throw new PermanentNotificationError("Notification outbox payload is invalid");
    }
    const payload = parsed.data;
    const text = formatNotificationText(payload, deps.env.APP_URL);

    if (channel === "telegram") {
      const token = deps.env.TELEGRAM_BOT_TOKEN;
      const chatId = deps.env.TELEGRAM_CHAT_ID;
      if (!token || !chatId) return;
      const outcome = await sendTelegramMessage({
        token,
        chatId,
        text,
        ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
        signal: context.signal,
      });
      if (!outcome.ok) {
        throw outcome.permanent
          ? new PermanentNotificationError(outcome.error)
          : new Error(outcome.error);
      }
      return;
    }

    if (channel === "smtp") {
      const host = deps.env.SMTP_HOST;
      const to = parseRecipients(deps.env.SMTP_TO);
      if (!host || to.length === 0) return;
      const from = deps.env.SMTP_FROM ?? deps.env.SMTP_USER;
      if (!from) throw new PermanentNotificationError("SMTP: не задан SMTP_FROM");
      const outcome = await sendMail({
        host,
        port: deps.env.SMTP_PORT,
        secure: deps.env.SMTP_SECURE,
        ...(deps.env.SMTP_USER ? { user: deps.env.SMTP_USER } : {}),
        ...(deps.env.SMTP_PASS ? { pass: deps.env.SMTP_PASS } : {}),
        from,
        to,
        subject: `${payload.titleRu}`,
        text,
        messageId: event.id,
        signal: context.signal,
      });
      if (!outcome.ok) {
        throw outcome.permanent
          ? new PermanentNotificationError(outcome.error)
          : new Error(outcome.error);
      }
      return;
    }

    throw new PermanentNotificationError(`Unsupported notification channel: ${channel}`);
  };
}
