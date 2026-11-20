import { normalizeHostname, registrableDomain } from "@seo/shared";
import { apiJson, type FetchLike } from "./http";

/**
 * F-T2-15 §17.6: поддомены из Certificate Transparency (crt.sh).
 *
 * CT — бесплатный публичный источник, брутфорса нет: берём только то, что
 * реально попало в сертификаты. crt.sh регулярно отвечает 502/таймаутом,
 * поэтому вызывающий обязан трактовать `ok: false` как «источник недоступен»
 * (source_unavailable), а не как «поддоменов нет».
 */

export const CRT_SH_ENDPOINT = "https://crt.sh/";
export const CT_MAX_NAMES = 1_000;
/**
 * crt.sh отдаёт мегабайты JSON и отвечает десятки секунд — общий таймаут
 * интеграций (15 с) его не покрывает. Это не «быстрый API», а тяжёлый отчёт.
 */
export const CT_TIMEOUT_MS = 60_000;

export interface CrtShOptions {
  fetchImpl?: FetchLike;
  /** Базовый URL crt.sh (подменяется в тестах). */
  endpoint?: string;
  /** Таймаут запроса; по умолчанию `CT_TIMEOUT_MS`. */
  timeoutMs?: number;
}

export type SubdomainLookup =
  | { ok: true; subdomains: string[]; truncated: boolean }
  | { ok: false; error: string };

interface CrtShRow {
  name_value?: unknown;
  common_name?: unknown;
}

/**
 * Имена из ответа crt.sh: `name_value` может содержать несколько строк через
 * перевод строки и wildcard (`*.example.com`). Берём только поддомены apex,
 * сам apex и чужие домены отбрасываем.
 */
export function parseCrtShNames(raw: unknown, domain: string): string[] {
  const apex = safeHost(domain);
  if (apex === null) return [];
  const rows = Array.isArray(raw) ? (raw as CrtShRow[]) : [];
  const found = new Set<string>();
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    for (const value of [row.name_value, row.common_name]) {
      if (typeof value !== "string") continue;
      for (const piece of value.split(/[\n,]+/)) {
        const host = safeHost(piece.trim().replace(/^\*\./, ""));
        if (host === null || host === apex) continue;
        // Только поддомены того же registrable domain: чужие имена в CT
        // (SAN соседних сайтов) нам не нужны.
        if (!host.endsWith(`.${apex}`)) continue;
        if (registrableDomain(host) !== registrableDomain(apex)) continue;
        found.add(host);
      }
    }
  }
  return [...found].sort();
}

function safeHost(value: string): string | null {
  if (value.length === 0) return null;
  try {
    return normalizeHostname(value);
  } catch {
    return null;
  }
}

/** Запрос CT-логов по apex-домену. */
export async function lookupSubdomains(
  domain: string,
  options: CrtShOptions = {},
): Promise<SubdomainLookup> {
  const apex = safeHost(domain);
  if (apex === null) return { ok: false, error: `Некорректный домен: ${domain}` };

  const base = (options.endpoint ?? CRT_SH_ENDPOINT).replace(/\/+$/, "");
  const url = `${base}/?q=${encodeURIComponent(`%.${apex}`)}&output=json`;
  const outcome = await apiJson<unknown>(
    options.fetchImpl,
    url,
    {
      method: "GET",
      headers: {
        accept: "application/json",
        "user-agent": "seo-service/0.1 (subdomains, §17.6)",
      },
    },
    options.timeoutMs ?? CT_TIMEOUT_MS,
  );
  if (!outcome.ok) return { ok: false, error: outcome.error };

  const all = parseCrtShNames(outcome.json, apex);
  return {
    ok: true,
    subdomains: all.slice(0, CT_MAX_NAMES),
    truncated: all.length > CT_MAX_NAMES,
  };
}

/**
 * §17.5: четыре варианта одного домена. `www.` уже в домене — не удваиваем.
 */
export function buildMirrorVariants(domain: string): string[] {
  const apex = safeHost(domain);
  if (apex === null) return [];
  const bare = apex.startsWith("www.") ? apex.slice(4) : apex;
  return [
    `http://${bare}`,
    `https://${bare}`,
    `http://www.${bare}`,
    `https://www.${bare}`,
  ];
}
