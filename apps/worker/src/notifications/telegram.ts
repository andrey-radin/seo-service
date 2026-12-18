import type { FetchLike } from "@seo/integrations";

/** Telegram Bot API без внешних зависимостей. Токен не попадает в ошибки. */

export interface TelegramMessageInput {
  token: string;
  chatId: string;
  text: string;
  fetchImpl?: FetchLike;
  signal?: AbortSignal;
  timeoutMs?: number;
  endpoint?: string;
}

export type ChannelSendOutcome =
  | { ok: true }
  | { ok: false; error: string; permanent: boolean };

export async function sendTelegramMessage(input: TelegramMessageInput): Promise<ChannelSendOutcome> {
  const token = input.token.trim();
  const chatId = input.chatId.trim();
  if (!token || !chatId) {
    return { ok: false, error: "Telegram: не заданы TELEGRAM_BOT_TOKEN или TELEGRAM_CHAT_ID", permanent: true };
  }
  const text = input.text.trim().slice(0, 4_000);
  if (!text) return { ok: false, error: "Telegram: пустой текст сообщения", permanent: true };

  const controller = new AbortController();
  const timeoutMs = input.timeoutMs ?? 15_000;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  input.signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const doFetch: FetchLike = input.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
    const endpoint = input.endpoint ?? `https://api.telegram.org/bot${token}/sendMessage`;
    const response = await doFetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
      signal: controller.signal,
    });
    let description = "";
    try {
      const json = (await response.json()) as { description?: unknown; ok?: unknown };
      if (typeof json.description === "string") description = json.description.slice(0, 200);
    } catch {
      description = "";
    }
    if (response.ok) return { ok: true };
    const permanent = response.status === 400 || response.status === 401
      || response.status === 403 || response.status === 404;
    const reason = description ? `: ${description}` : "";
    return {
      ok: false,
      error: `Telegram: HTTP ${response.status}${reason}`,
      permanent,
    };
  } catch (error) {
    const aborted = (error as { name?: string })?.name === "AbortError" || input.signal?.aborted;
    return {
      ok: false,
      error: aborted
        ? `Telegram: таймаут или отмена (${Math.round(timeoutMs / 1000)} с)`
        : error instanceof Error
          ? `Telegram: сетевая ошибка ${error.message}`.slice(0, 300)
          : "Telegram: сетевая ошибка",
      permanent: false,
    };
  } finally {
    clearTimeout(timer);
    input.signal?.removeEventListener("abort", onAbort);
  }
}
