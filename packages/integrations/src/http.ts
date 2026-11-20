/**
 * Общий HTTP-слой внешних интеграций.
 *
 * Порты донорского lib/integrations.ts (seo-center, SHA 459da797..),
 * секции apiJson/fail/readBody — строгий TS. См. THIRD_PARTY_NOTICES.md.
 *
 * Все outbound-запросы идут через fetchImpl (инъекция для тестов и SSRF-контроля);
 * при отсутствии — используется глобальный fetch. Никаких платных/левых данных.
 */

export interface FetchResponse {
  ok: boolean;
  status: number;
  text(): Promise<string>;
  json(): Promise<unknown>;
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<FetchResponse>;

export const INTEGRATION_TIMEOUT_MS = 15_000;

export interface HttpResult<T> {
  ok: true;
  json: T;
}

/** Ошибка интеграции: timeout/сеть/HTTP/не-JSON. */
export interface HttpFailure {
  ok: false;
  error: string;
}

export type HttpOutcome<T> = HttpResult<T> | HttpFailure;

const readBody = async (response: { text(): Promise<string> }): Promise<string> => {
  try {
    return (await response.text()).replace(/\s+/g, " ").trim().slice(0, 200);
  } catch {
    return "";
  }
};

export async function apiJson<T = unknown>(
  fetchImpl: FetchLike | undefined,
  url: string,
  init?: RequestInit,
  timeoutMs: number = INTEGRATION_TIMEOUT_MS,
): Promise<HttpOutcome<T>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const doFetch: FetchLike = fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
    const response = await doFetch(url, { ...init, signal: controller.signal });
    if (!response.ok) {
      const body = await readBody(response);
      return { ok: false, error: `HTTP ${response.status}${body ? `: ${body}` : ""}` };
    }
    try {
      return { ok: true, json: (await response.json()) as T };
    } catch {
      return { ok: false, error: "Ответ API не является JSON" };
    }
  } catch (error) {
    const aborted = (error as { name?: string })?.name === "AbortError";
    return {
      ok: false,
      error: aborted
        ? `Превышен таймаут ${timeoutMs / 1000} с`
        : error instanceof Error
          ? `Сетевая ошибка: ${error.message}`
          : "Сетевая ошибка",
    };
  } finally {
    clearTimeout(timer);
  }
}

/** Небезопасный глобальный fetch как FetchLike (по умолчанию). */
export function defaultFetch(): FetchLike {
  return globalThis.fetch as unknown as FetchLike;
}

export { readBody };
