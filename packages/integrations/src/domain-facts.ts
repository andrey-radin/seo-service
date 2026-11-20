import { apiJson, type FetchLike } from "./http";

/**
 * F-T2-06 «Быстрый анализ списка сайтов»: бесплатные публичные источники фактов
 * о домене — RDAP (дата регистрации) и Wayback CDX (первая сохранённая копия).
 *
 * ИКС здесь отсутствует осознанно: публичного API нет (§11.10), значение обязано
 * оставаться «н/д», а не симулироваться. SSL считается по реальному TLS-сокету
 * в worker-е (`fetchPage` → `tls`), а не по «сайт открылся».
 *
 * Оба вызова честно деградируют: недоступный источник даёт `ok: false` с
 * причиной, пустой/неожиданный ответ — `null` + пояснение.
 */

export const RDAP_DOMAIN_BASE = "https://rdap.org/domain";
export const WAYBACK_CDX_URL = "https://web.archive.org/cdx/search/cdx";

export type DomainRegistrationOutcome =
  | { ok: true; createdAt: string | null; detail: string | null }
  | { ok: false; error: string };

interface RdapEvent {
  eventAction?: unknown;
  eventDate?: unknown;
}

interface RdapJson {
  events?: unknown;
}

function isoOrNull(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export interface RdapOptions {
  fetchImpl?: FetchLike;
  endpoint?: string;
}

/**
 * Дата регистрации домена через RDAP. `rdap.org` — bootstrap-редиректор на
 * RDAP нужного реестра; для .com/.org работает без ключа.
 */
export async function lookupRdapRegistration(
  domain: string,
  options: RdapOptions = {},
): Promise<DomainRegistrationOutcome> {
  const base = (options.endpoint ?? RDAP_DOMAIN_BASE).replace(/\/+$/, "");
  const url = `${base}/${encodeURIComponent(domain)}`;
  const outcome = await apiJson<RdapJson>(options.fetchImpl, url, {
    method: "GET",
    headers: {
      accept: "application/rdap+json, application/json",
      "user-agent": "seo-service/0.1 (domain facts)",
    },
  });
  if (!outcome.ok) {
    // 404 — домена нет в RDAP (не зарегистрирован или реестр не поддерживает).
    if (outcome.error.startsWith("HTTP 404")) {
      return { ok: true, createdAt: null, detail: "домен не найден в RDAP" };
    }
    return { ok: false, error: outcome.error };
  }

  const events = Array.isArray(outcome.json.events) ? (outcome.json.events as RdapEvent[]) : [];
  const registration = events.find(
    (event) => typeof event?.eventAction === "string" && event.eventAction === "registration",
  );
  if (!registration) {
    return {
      ok: true,
      createdAt: null,
      detail: "RDAP не вернул событие registration",
    };
  }
  const createdAt = isoOrNull(registration.eventDate);
  return {
    ok: true,
    createdAt,
    detail: createdAt ? null : "RDAP вернул registration без корректной даты",
  };
}

export type WaybackOutcome =
  | { ok: true; firstCapture: string | null; detail: string | null }
  | { ok: false; error: string };

export interface WaybackOptions {
  fetchImpl?: FetchLike;
  endpoint?: string;
}

/**
 * Первая сохранённая копия в Wayback Machine. Это подсказка о возрасте сайта,
 * а не подтверждение индексации поисковиком.
 */
export async function lookupWaybackFirstCapture(
  domain: string,
  options: WaybackOptions = {},
): Promise<WaybackOutcome> {
  const endpoint = options.endpoint ?? WAYBACK_CDX_URL;
  const url =
    `${endpoint}?url=${encodeURIComponent(domain)}` +
    "&output=json&limit=1&fl=timestamp&filter=statuscode:200";
  const outcome = await apiJson<string[][]>(options.fetchImpl, url, { method: "GET" });
  if (!outcome.ok) return { ok: false, error: outcome.error };

  const rows = Array.isArray(outcome.json) ? outcome.json : [];
  const stamp = rows[1]?.[0];
  if (typeof stamp !== "string" || !/^\d{14}$/.test(stamp)) {
    return { ok: true, firstCapture: null, detail: "в Wayback нет сохранённых копий" };
  }
  const year = stamp.slice(0, 4);
  const month = stamp.slice(4, 6);
  const day = stamp.slice(6, 8);
  return { ok: true, firstCapture: `${year}-${month}-${day}`, detail: null };
}
