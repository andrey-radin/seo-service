import { createServer } from "node:net";
import { describe, expect, it } from "vitest";
import type { FetchLike, FetchResponse } from "@seo/integrations";
import type { NotificationOutboxRow } from "@seo/db";
import { createOutboxChannelDispatcher, formatNotificationText } from "./dispatch";
import { buildSmtpMessage, dotStuff, encodeSubject, parseRecipients, sendSmtpMail } from "./smtp";

function event(overrides: Partial<NotificationOutboxRow> = {}): NotificationOutboxRow {
  return {
    id: "55555555-5555-4555-8555-555555555555",
    workspaceId: "22222222-2222-4222-8222-222222222222",
    eventType: "notification.telegram",
    aggregateType: "notification",
    aggregateId: "44444444-4444-4444-8444-444444444444",
    dedupeKey: "notification:44444444-4444-4444-8444-444444444444:telegram",
    payload: {
      notificationId: "44444444-4444-4444-8444-444444444444",
      projectId: "33333333-3333-4333-8333-333333333333",
      kind: "report_ready",
      severity: "info",
      titleRu: "Отчёт готов: quick_audit",
      bodyRu: "Файлы доступны в результатах.",
      entityType: "run",
      entityId: "66666666-6666-4666-8666-666666666666",
      actionRequired: false,
      createdAt: "2026-12-01T10:00:00.000Z",
    },
    status: "processing",
    attempts: 1,
    availableAt: new Date("2026-12-01T10:00:00.000Z"),
    processedAt: null,
    error: null,
    createdAt: new Date("2026-12-01T10:00:00.000Z"),
    ...overrides,
  };
}

const ENV = {
  APP_URL: "https://seo.example.com",
  TELEGRAM_BOT_TOKEN: "secret-token",
  TELEGRAM_CHAT_ID: "123",
  SMTP_HOST: "smtp.example.com",
  SMTP_PORT: 587,
  SMTP_SECURE: false,
  SMTP_USER: "user",
  SMTP_PASS: "secret-pass",
  SMTP_FROM: "seo@example.com",
  SMTP_TO: "a@example.com, b@example.com",
};

function response(body: unknown, status = 200): FetchResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() { return JSON.stringify(body); },
    async json() { return body; },
  };
}

describe("formatNotificationText", () => {
  it("добавляет ссылку на проект и не раскрывает секреты", () => {
    const text = formatNotificationText(
      event().payload as Parameters<typeof formatNotificationText>[0],
      "https://seo.example.com/",
    );
    expect(text).toContain("[info] Отчёт готов: quick_audit");
    expect(text).toContain("https://seo.example.com/projects/33333333-3333-4333-8333-333333333333");
  });
});

describe("createOutboxChannelDispatcher", () => {
  it("делегирует события публикации в UI-адаптер", async () => {
    let delegated = 0;
    const deliver = createOutboxChannelDispatcher({
      env: { ...ENV, TELEGRAM_BOT_TOKEN: undefined, TELEGRAM_CHAT_ID: undefined },
      deliverPublication: async () => { delegated += 1; },
    });
    await deliver(event({ aggregateType: "publication", eventType: "content.published" }), {
      signal: new AbortController().signal,
    });
    expect(delegated).toBe(1);
  });

  it("Telegram: отправляет текст и классифицирует ошибки", async () => {
    const requests: Array<{ url: string; body: string }> = [];
    const fetchImpl: FetchLike = async (url, init) => {
      requests.push({ url, body: String(init?.body ?? "") });
      return response({ ok: true, result: {} });
    };
    const deliver = createOutboxChannelDispatcher({
      env: ENV,
      fetchImpl,
      deliverPublication: async () => undefined,
    });
    await deliver(event(), { signal: new AbortController().signal });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toContain("api.telegram.org/botsecret-token/sendMessage");
    expect(requests[0]?.body).toContain("Отчёт готов: quick_audit");

    const unauthorized = createOutboxChannelDispatcher({
      env: ENV,
      fetchImpl: async () => response({ ok: false, description: "Unauthorized" }, 401),
      deliverPublication: async () => undefined,
    });
    await expect(unauthorized(event(), { signal: new AbortController().signal }))
      .rejects.toMatchObject({ name: "PermanentNotificationError" });

    const transient = createOutboxChannelDispatcher({
      env: ENV,
      fetchImpl: async () => response({ ok: false, description: "Bad Gateway" }, 502),
      deliverPublication: async () => undefined,
    });
    await expect(transient(event(), { signal: new AbortController().signal }))
      .rejects.toMatchObject({ name: "Error" });
    try {
      await transient(event(), { signal: new AbortController().signal });
    } catch (error) {
      expect(String(error)).not.toContain("secret-token");
    }
  });

  it("не настроенный канал пропускается без ошибки", async () => {
    let fetched = 0;
    const deliver = createOutboxChannelDispatcher({
      env: { ...ENV, TELEGRAM_BOT_TOKEN: undefined, TELEGRAM_CHAT_ID: undefined },
      fetchImpl: async () => { fetched += 1; return response({ ok: true }); },
      deliverPublication: async () => undefined,
    });
    await deliver(event(), { signal: new AbortController().signal });
    expect(fetched).toBe(0);
  });

  it("SMTP: собирает письмо из payload и передаёт в транспорт", async () => {
    const sent: Array<{ subject: string; text: string; messageId: string; to: readonly string[] }> = [];
    const deliver = createOutboxChannelDispatcher({
      env: ENV,
      deliverPublication: async () => undefined,
      sendMail: async (input) => {
        sent.push({ subject: input.subject, text: input.text, messageId: input.messageId, to: input.to });
        return { ok: true };
      },
    });
    await deliver(event({ eventType: "notification.smtp" }), { signal: new AbortController().signal });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      subject: "Отчёт готов: quick_audit",
      messageId: "55555555-5555-4555-8555-555555555555",
    });
    expect(sent[0]?.to).toEqual(["a@example.com", "b@example.com"]);
  });

  it("битый payload — permanent-ошибка", async () => {
    const deliver = createOutboxChannelDispatcher({
      env: ENV,
      deliverPublication: async () => undefined,
    });
    await expect(deliver(event({ payload: { broken: true } }), { signal: new AbortController().signal }))
      .rejects.toMatchObject({ name: "PermanentNotificationError" });
  });
});

describe("smtp helpers", () => {
  it("разбирает получателей, экранирует точки и кодирует тему", () => {
    expect(parseRecipients("a@example.com, b@example.com; c@example.com")).toEqual([
      "a@example.com", "b@example.com", "c@example.com",
    ]);
    expect(dotStuff("line1\r\n.starts-with-dot")).toBe("line1\r\n..starts-with-dot");
    expect(encodeSubject("Отчёт готов")).toMatch(/^=\?UTF-8\?B\?/);
    const message = buildSmtpMessage({
      from: "seo@example.com",
      to: ["a@example.com"],
      subject: "Тема",
      text: "Текст",
      messageId: "evt-1",
      date: new Date("2026-12-01T10:00:00Z"),
    });
    expect(message).toContain("Message-ID: <evt-1@seo-center.local>");
    expect(message).toContain("Content-Type: text/plain; charset=UTF-8");
  });

  it("отправляет письмо через SMTP-сервер без AUTH (локальный тест)", async () => {
    const received: string[] = [];
    const server = createServer((socket) => {
      socket.on("error", () => undefined);
      socket.write("220 test ESMTP\r\n");
      let buffer = "";
      let inData = false;
      socket.on("data", (chunk) => {
        buffer += chunk.toString("utf8");
        for (;;) {
          if (inData) {
            const end = buffer.indexOf("\r\n.\r\n");
            if (end < 0) return;
            received.push(buffer.slice(0, end));
            buffer = buffer.slice(end + 5);
            inData = false;
            socket.write("250 queued\r\n");
            continue;
          }
          const lineEnd = buffer.indexOf("\r\n");
          if (lineEnd < 0) return;
          const line = buffer.slice(0, lineEnd);
          buffer = buffer.slice(lineEnd + 2);
          if (line.startsWith("EHLO")) socket.write("250-test\r\n250 OK\r\n");
          else if (line.startsWith("MAIL FROM") || line.startsWith("RCPT TO")) socket.write("250 OK\r\n");
          else if (line === "DATA") {
            inData = true;
            socket.write("354 go ahead\r\n");
          } else if (line === "QUIT") {
            socket.write("221 bye\r\n");
            socket.end();
          }
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    try {
      const outcome = await sendSmtpMail({
        host: "127.0.0.1",
        port,
        secure: false,
        from: "seo@example.com",
        to: ["a@example.com"],
        subject: "Тема",
        text: "Привет",
        messageId: "evt-1",
        timeoutMs: 5_000,
      });
      expect(outcome).toEqual({ ok: true });
      expect(received).toHaveLength(1);
      expect(received[0]).toContain("Привет");
      expect(received[0]).toContain("Message-ID: <evt-1@seo-center.local>");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
