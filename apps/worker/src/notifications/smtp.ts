import { connect as netConnect, type Socket } from "node:net";
import { connect as tlsConnect } from "node:tls";
import type { ChannelSendOutcome } from "./telegram";

/**
 * Минимальный SMTP-клиент без внешних зависимостей:
 * - порт 465 / SMTP_SECURE=true — implicit TLS;
 * - порт 587 — STARTTLS (AUTH по открытому каналу запрещён);
 * - AUTH PLAIN с fallback на LOGIN, MAIL/RCPT/DATA, UTF-8.
 * Пароль не попадает в текст ошибок.
 */

export interface SmtpMessageInput {
  host: string;
  port: number;
  secure?: boolean;
  user?: string;
  pass?: string;
  from: string;
  to: readonly string[];
  subject: string;
  text: string;
  /** Детерминированный идентификатор события для Message-ID. */
  messageId: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export function parseRecipients(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(/[,;\s]+/)
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
}

export function dotStuff(body: string): string {
  return body
    .replace(/\r?\n/g, "\r\n")
    .split("\r\n")
    .map((line) => (line.startsWith(".") ? `.${line}` : line))
    .join("\r\n");
}

export function encodeSubject(subject: string): string {
  const clean = subject.replace(/[\r\n]+/g, " ").trim();
  return `=?UTF-8?B?${Buffer.from(clean, "utf8").toString("base64")}?=`;
}

export function buildSmtpMessage(input: {
  from: string;
  to: readonly string[];
  subject: string;
  text: string;
  messageId: string;
  date?: Date;
}): string {
  const from = input.from.replace(/[\r\n]+/g, " ").trim();
  const to = input.to.map((value) => value.replace(/[\r\n]+/g, " ").trim()).join(", ");
  const id = input.messageId.replace(/[^A-Za-z0-9._@-]/g, "");
  const headers = [
    `From: ${from}`,
    `To: ${to}`,
    `Subject: ${encodeSubject(input.subject)}`,
    `Date: ${(input.date ?? new Date()).toUTCString()}`,
    `Message-ID: <${id}@seo-center.local>`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: 8bit",
  ];
  return `${headers.join("\r\n")}\r\n\r\n${dotStuff(input.text)}`;
}

class LineReader {
  private buffer = "";
  private lines: string[] = [];
  private waiters: Array<{ resolve: (line: string) => void; reject: (error: Error) => void }> = [];
  private failure: Error | null = null;
  private readonly onData = (chunk: Buffer) => {
    this.buffer += chunk.toString("utf8");
    let index = this.buffer.indexOf("\n");
    while (index >= 0) {
      const line = this.buffer.slice(0, index).replace(/\r$/, "");
      this.buffer = this.buffer.slice(index + 1);
      const waiter = this.waiters.shift();
      if (waiter) waiter.resolve(line);
      else this.lines.push(line);
      index = this.buffer.indexOf("\n");
    }
  };
  private readonly onError = (error: Error) => this.fail(error);
  private readonly onClose = () => this.fail(new Error("соединение закрыто"));

  constructor(private readonly socket: Socket) {
    socket.on("data", this.onData);
    socket.on("error", this.onError);
    socket.on("close", this.onClose);
  }

  private fail(error: Error): void {
    if (this.failure) return;
    this.failure = error;
    for (const waiter of this.waiters.splice(0)) waiter.reject(error);
  }

  nextLine(): Promise<string> {
    const line = this.lines.shift();
    if (line !== undefined) return Promise.resolve(line);
    if (this.failure) return Promise.reject(this.failure);
    return new Promise((resolve, reject) => this.waiters.push({ resolve, reject }));
  }

  detach(): void {
    this.socket.off("data", this.onData);
    this.socket.off("error", this.onError);
    this.socket.off("close", this.onClose);
  }
}

interface Reply {
  code: number;
  text: string;
}

async function readReply(reader: LineReader): Promise<Reply> {
  const lines: string[] = [];
  for (;;) {
    const line = await reader.nextLine();
    lines.push(line);
    if (line.length < 4 || line[3] !== "-") break;
  }
  const code = Number(lines[0]?.slice(0, 3) ?? 0);
  return { code, text: lines.join("\n") };
}

function expectCode(stage: string, reply: Reply, expected: (code: number) => boolean): void {
  if (!expected(reply.code)) {
    const error = new Error(`SMTP: ${stage} — ${reply.code} ${reply.text.slice(0, 200)}`);
    (error as Error & { smtpCode?: number }).smtpCode = reply.code;
    throw error;
  }
}

function isPermanent(error: unknown): boolean {
  const code = (error as { smtpCode?: number })?.smtpCode;
  if (typeof code === "number") return code >= 500;
  return false;
}

function sanitizeAddress(value: string): string | null {
  const clean = value.replace(/[\r\n]+/g, " ").trim();
  if (!clean || clean.includes("\r") || clean.includes("\n")) return null;
  return clean;
}

export async function sendSmtpMail(input: SmtpMessageInput): Promise<ChannelSendOutcome> {
  const host = input.host.trim();
  const from = sanitizeAddress(input.from);
  const to = input.to.map(sanitizeAddress).filter((value): value is string => Boolean(value));
  if (!host || !from || to.length === 0) {
    return {
      ok: false,
      error: "SMTP: не заданы SMTP_HOST, SMTP_FROM или SMTP_TO",
      permanent: true,
    };
  }
  const timeoutMs = input.timeoutMs ?? 15_000;
  const secure = input.secure === true || input.port === 465;
  const sockets: Socket[] = [];
  let reader: LineReader | null = null;
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    for (const socket of sockets) socket.destroy(new Error("SMTP timeout"));
  }, timeoutMs);
  const onAbort = () => {
    timedOut = true;
    for (const socket of sockets) socket.destroy(new Error("SMTP aborted"));
  };
  input.signal?.addEventListener("abort", onAbort, { once: true });

  const openSocket = (): Socket => {
    const socket = secure
      ? tlsConnect({ host, port: input.port, servername: host })
      : netConnect({ host, port: input.port });
    sockets.push(socket);
    socket.on("error", () => undefined);
    socket.setTimeout(timeoutMs, () => socket.destroy(new Error("SMTP timeout")));
    return socket;
  };

  try {
    let socket = openSocket();
    reader = new LineReader(socket);
    expectCode("greeting", await readReply(reader), (code) => code === 220);
    socket.write("EHLO seo-center.local\r\n");
    let ehlo = await readReply(reader);
    expectCode("EHLO", ehlo, (code) => code === 250);

    if (!secure) {
      if (/STARTTLS/i.test(ehlo.text)) {
        socket.write("STARTTLS\r\n");
        expectCode("STARTTLS", await readReply(reader), (code) => code === 220);
        reader.detach();
        const upgraded = tlsConnect({ socket, servername: host });
        sockets.push(upgraded);
        upgraded.on("error", () => undefined);
        upgraded.setTimeout(timeoutMs, () => upgraded.destroy(new Error("SMTP timeout")));
        socket = upgraded;
        reader = new LineReader(upgraded);
        socket.write("EHLO seo-center.local\r\n");
        ehlo = await readReply(reader);
        expectCode("EHLO после STARTTLS", ehlo, (code) => code === 250);
      } else if (input.user || input.pass) {
        return {
          ok: false,
          error: "SMTP: сервер не поддерживает STARTTLS — AUTH по открытому каналу запрещён",
          permanent: true,
        };
      }
    }

    if (input.user || input.pass) {
      if (!input.user || !input.pass) {
        return { ok: false, error: "SMTP: нужны SMTP_USER и SMTP_PASS вместе", permanent: true };
      }
      const authLine = ehlo.text.toUpperCase();
      const supportsPlain = /AUTH[^\n]*\bPLAIN\b/.test(authLine) || !/AUTH[^\n]*\bLOGIN\b/.test(authLine);
      let authed = false;
      if (supportsPlain) {
        socket.write(`AUTH PLAIN ${Buffer.from(`\u0000${input.user}\u0000${input.pass}`, "utf8").toString("base64")}\r\n`);
        const reply = await readReply(reader);
        if (reply.code === 235) authed = true;
        else if (reply.code !== 500 && reply.code !== 504) expectCode("AUTH PLAIN", reply, () => false);
      }
      if (!authed) {
        socket.write("AUTH LOGIN\r\n");
        expectCode("AUTH LOGIN", await readReply(reader), (code) => code === 334);
        socket.write(`${Buffer.from(input.user, "utf8").toString("base64")}\r\n`);
        expectCode("AUTH LOGIN user", await readReply(reader), (code) => code === 334);
        socket.write(`${Buffer.from(input.pass, "utf8").toString("base64")}\r\n`);
        expectCode("AUTH LOGIN pass", await readReply(reader), (code) => code === 235);
      }
    }

    socket.write(`MAIL FROM:<${from}>\r\n`);
    expectCode("MAIL FROM", await readReply(reader), (code) => code === 250);
    for (const recipient of to) {
      socket.write(`RCPT TO:<${recipient}>\r\n`);
      expectCode("RCPT TO", await readReply(reader), (code) => code === 250 || code === 251);
    }
    socket.write("DATA\r\n");
    expectCode("DATA", await readReply(reader), (code) => code === 354);
    const message = buildSmtpMessage({
      from,
      to,
      subject: input.subject,
      text: input.text,
      messageId: input.messageId,
    });
    socket.write(`${message}\r\n.\r\n`);
    expectCode("DATA end", await readReply(reader), (code) => code === 250);
    socket.write("QUIT\r\n");
    socket.end();
    return { ok: true };
  } catch (error) {
    const permanent = isPermanent(error);
    const message = error instanceof Error ? error.message : String(error);
    const safeMessage = input.pass ? message.split(input.pass).join("***") : message;
    return {
      ok: false,
      error: timedOut
        ? `SMTP: таймаут или отмена (${Math.round(timeoutMs / 1000)} с)`
        : safeMessage.slice(0, 300),
      permanent,
    };
  } finally {
    clearTimeout(timer);
    input.signal?.removeEventListener("abort", onAbort);
    reader?.detach();
    for (const socket of sockets) socket.destroy();
  }
}
