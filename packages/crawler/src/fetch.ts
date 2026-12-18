import { lookup } from "node:dns/promises";
import { Agent as HttpAgent, request as httpRequest } from "node:http";
import { Agent as HttpsAgent, request as httpsRequest } from "node:https";
import type { IncomingHttpHeaders } from "node:http";
import { isIP } from "node:net";
import {
  SsrfError,
  assertOutboundHttpUrl,
  assertResolvedAddresses,
  decodeBody,
  normalizeUrl,
} from "@seo/shared";
import type {
  FetchPolicyOptions,
  FetchResult,
  TlsInfo,
  Transport,
  TransportResponse,
} from "./types";

/**
 * HTTP-транспорт краулера (§8, §11.2):
 * - SSRF-политика на каждом URL и на каждом redirect;
 * - DNS-pinning: резолвим один раз, коннектимся только к проверенному адресу;
 * - ручные redirect'ы (чтобы проверить каждый hop), TTFB, ограничение тела.
 */

export const DEFAULT_USER_AGENT = "seo-service-crawler/0.1";
export const DEFAULT_MAX_REDIRECTS = 5;
export const DEFAULT_TIMEOUT_MS = 20_000;
export const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export type CrawlFetchErrorKind = "invalid_url" | "ssrf" | "network" | "timeout" | "redirect";

export class CrawlFetchError extends Error {
  readonly kind: CrawlFetchErrorKind;
  readonly url: string;

  constructor(kind: CrawlFetchErrorKind, url: string, cause?: unknown) {
    const suffix = cause instanceof Error ? `: ${cause.message}` : "";
    super(`${kind} for ${url}${suffix}`);
    this.name = "CrawlFetchError";
    this.kind = kind;
    this.url = url;
    this.cause = cause;
  }
}

export class CrawlAbortedError extends Error {
  readonly url: string;

  constructor(url: string) {
    super(`crawl aborted at ${url}`);
    this.name = "CrawlAbortedError";
    this.url = url;
  }
}

async function defaultResolveHost(hostname: string): Promise<readonly string[]> {
  const entries = await lookup(hostname, { all: true, verbatim: true });
  return entries.map((entry) => entry.address);
}

function headerRecord(headers: IncomingHttpHeaders): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    result[name.toLowerCase()] = Array.isArray(value) ? value.join(", ") : value;
  }
  return result;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** TLS-метаданные соединения: сертификат, срок, протокол (для tech_checks §11.2). */
export function readTls(socket: unknown): TlsInfo | undefined {
  const tlsSocket = socket as
    | {
        authorized?: boolean;
        authorizationError?: string | null;
        getPeerCertificate?: (detailed?: boolean) => Record<string, unknown>;
        getProtocol?: () => string | null;
      }
    | undefined;
  if (!tlsSocket || typeof tlsSocket.getPeerCertificate !== "function") return undefined;

  let cert: Record<string, unknown>;
  try {
    cert = tlsSocket.getPeerCertificate(false) ?? {};
  } catch {
    return undefined;
  }
  // Пустой объект — сертификат не получен; не выдумываем «всё хорошо».
  if (!cert || Object.keys(cert).length === 0) return undefined;

  const validToRaw = typeof cert.valid_to === "string" ? cert.valid_to : null;
  const validToDate = validToRaw ? new Date(validToRaw) : null;
  const daysRemaining =
    validToDate && !Number.isNaN(validToDate.getTime())
      ? Math.floor((validToDate.getTime() - Date.now()) / 86_400_000)
      : null;

  const subject = cert.subject as { CN?: string } | undefined;
  const issuer = cert.issuer as { O?: string; CN?: string } | undefined;

  return {
    authorized: typeof tlsSocket.authorized === "boolean" ? tlsSocket.authorized : null,
    authorizationError: tlsSocket.authorizationError ? String(tlsSocket.authorizationError) : null,
    validFrom: typeof cert.valid_from === "string" ? cert.valid_from : null,
    validTo: validToRaw,
    daysRemaining,
    subject: subject?.CN ?? null,
    issuer: issuer?.O ?? issuer?.CN ?? null,
    protocol: typeof tlsSocket.getProtocol === "function" ? tlsSocket.getProtocol() : null,
  };
}

/** Транспорт по умолчанию: node:http(s) с пиннингом адреса и таймаутом. */
export function createNodeTransport(): Transport {
  // Keep-alive агенты на время одного обхода: без них каждый запрос — новый
  // TCP(+TLS) handshake (~100–300 мс на https-страницу). Пул живёт вместе
  // с транспортом (один обход), поэтому pinned-адреса не «протухают» между
  // краулами. Повторное использование сокета для GET безопасно: Node сам
  // ретраит идемпотентные запросы при ECONNRESET на переиспользованном сокете.
  const httpAgent = new HttpAgent({ keepAlive: true, maxSockets: 64, keepAliveMsecs: 30_000 });
  const httpsAgent = new HttpsAgent({ keepAlive: true, maxSockets: 64, keepAliveMsecs: 30_000 });
  return (rawUrl, options) =>
    new Promise<TransportResponse>((resolve, reject) => {
      let url: URL;
      try {
        url = new URL(rawUrl);
      } catch (error) {
        reject(new CrawlFetchError("invalid_url", rawUrl, error));
        return;
      }
      if (url.protocol !== "http:" && url.protocol !== "https:") {
        reject(new CrawlFetchError("invalid_url", rawUrl));
        return;
      }

      const started = performance.now();
      let settled = false;
      const settle = (fn: () => void): void => {
        if (settled) return;
        settled = true;
        fn();
      };

      const pinned = options.pinnedAddress;
      const pinnedFamily = pinned && isIP(pinned) === 6 ? 6 : 4;
      // Node >= 20 с autoSelectFamily зовёт lookup с { all: true } и ждёт МАССИВ
      // адресов; одиночный адрес в этом режиме даёт ERR_INVALID_IP_ADDRESS.
      const lookupFn = pinned
        ? (
            _hostname: string,
            lookupOptions: { all?: boolean } | undefined,
            callback: (
              err: NodeJS.ErrnoException | null,
              address?: string | Array<{ address: string; family: number }>,
              family?: number,
            ) => void,
          ): void => {
            if (lookupOptions?.all) {
              callback(null, [{ address: pinned, family: pinnedFamily }]);
              return;
            }
            callback(null, pinned, pinnedFamily);
          }
        : undefined;

      const requestFn = url.protocol === "https:" ? httpsRequest : httpRequest;
      const req = requestFn(
        url,
        {
          method: "GET",
          agent: url.protocol === "https:" ? httpsAgent : httpAgent,
          headers: { ...options.headers, "accept-encoding": "identity" },
          signal: options.signal,
          ...(lookupFn ? { lookup: lookupFn as never } : {}),
        },
        (res) => {
          const ttfbMs = Math.max(0, Math.round(performance.now() - started));
          const tls = url.protocol === "https:" ? readTls(res.socket) : undefined;
          const chunks: Buffer[] = [];
          let size = 0;
          let truncated = false;

          const respond = (): void => {
            settle(() =>
              resolve({
                status: res.statusCode ?? 0,
                headers: headerRecord(res.headers),
                body: Buffer.concat(chunks),
                truncated,
                ttfbMs,
                ...(tls ? { tls } : {}),
              }),
            );
          };

          res.on("data", (chunk: Buffer) => {
            if (truncated) return;
            const remaining = options.maxBytes - size;
            if (chunk.length >= remaining) {
              if (remaining > 0) {
                chunks.push(chunk.subarray(0, remaining));
                size += remaining;
              }
              truncated = true;
              respond();
              res.destroy();
              return;
            }
            chunks.push(chunk);
            size += chunk.length;
          });
          res.on("end", respond);
          res.on("error", (error) => {
            settle(() => reject(new CrawlFetchError("network", rawUrl, error)));
          });
        },
      );

      req.setTimeout(options.timeoutMs, () => {
        settle(() => reject(new CrawlFetchError("timeout", rawUrl, new Error("request timeout"))));
        req.destroy();
      });
      req.on("error", (error) => {
        if (error instanceof CrawlFetchError || error instanceof CrawlAbortedError) {
          settle(() => reject(error));
          return;
        }
        if (options.signal?.aborted || error.name === "AbortError") {
          settle(() => reject(new CrawlAbortedError(rawUrl)));
          return;
        }
        settle(() => reject(new CrawlFetchError("network", rawUrl, error)));
      });
      req.end();
    });
}

function assertSafeUrl(rawUrl: string, options: FetchPolicyOptions): URL {
  try {
    return assertOutboundHttpUrl(rawUrl, {
      internalAllowlist: options.internalAllowlist,
      allowedPorts: options.allowedPorts,
    });
  } catch (error) {
    if (error instanceof SsrfError) throw new CrawlFetchError("ssrf", rawUrl, error);
    throw new CrawlFetchError("invalid_url", rawUrl, error);
  }
}

/**
 * Один GET с ручной обработкой redirect'ов. 4xx/5xx не считаются ошибкой
 * транспорта: статус уходит в результат, правило http-status-error само
 * превратит его в finding.
 */
export async function fetchPage(
  rawUrl: string,
  options: FetchPolicyOptions = {},
): Promise<FetchResult> {
  const transport = options.transport ?? createNodeTransport();
  const resolveHost = options.resolveHost ?? defaultResolveHost;
  const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const userAgent = options.userAgent ?? DEFAULT_USER_AGENT;

  let startUrl: string;
  try {
    const parsed = new URL(rawUrl.trim());
    // Запрошенный путь отправляем как есть: срезанный слэш (/about → /about/)
    // сайт встречает 301-ем обратно, и обход зацикливается. Дедуп страниц
    // делает urlDedupKey, а не транспорт.
    startUrl = normalizeUrl(rawUrl, {
      trailingSlash: parsed.pathname.endsWith("/") && parsed.pathname !== "/",
    });
  } catch (error) {
    throw new CrawlFetchError("invalid_url", rawUrl, error);
  }

  let current = startUrl;
  const redirects: string[] = [];

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    if (options.signal?.aborted) throw new CrawlAbortedError(current);

    const url = assertSafeUrl(current, options);

    let pinned: string | undefined;
    try {
      const addresses = await resolveHost(url.hostname);
      pinned = assertResolvedAddresses({ hostname: url.hostname, addresses }, {
        internalAllowlist: options.internalAllowlist,
        allowedPorts: options.allowedPorts,
      })[0];
    } catch (error) {
      if (error instanceof SsrfError) throw new CrawlFetchError("ssrf", current, error);
      throw new CrawlFetchError("network", current, error);
    }

    let response: TransportResponse;
    try {
      response = await transport(current, {
        headers: {
          "user-agent": userAgent,
          accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          ...options.headers,
        },
        signal: options.signal,
        timeoutMs,
        maxBytes,
        pinnedAddress: pinned,
      });
    } catch (error) {
      if (error instanceof CrawlFetchError || error instanceof CrawlAbortedError) throw error;
      throw new CrawlFetchError("network", current, error);
    }

    const location = response.headers["location"];
    // maxRedirects === 0 — «не следовать»: редирект отдаётся как результат,
    // а не превращается в ошибку (tech_checks снимает цепочку по шагам).
    if (REDIRECT_STATUSES.has(response.status) && location && maxRedirects > 0) {
      if (hop === maxRedirects) {
        throw new CrawlFetchError(
          "redirect",
          current,
          new Error(`more than ${maxRedirects} redirects`),
        );
      }
      let next: string;
      try {
        const resolved = new URL(location, current);
        // Хвостовой слэш обязан сохраниться: /about → 301 /about/ это не цикл,
        // а нормальное поведение сайта. normalizeUrl без флага его срезает.
        next = normalizeUrl(resolved.toString(), {
          trailingSlash: resolved.pathname.endsWith("/") && resolved.pathname !== "/",
        });
      } catch (error) {
        throw new CrawlFetchError("redirect", current, error);
      }
      redirects.push(next);
      current = next;
      continue;
    }

    const contentType = response.headers["content-type"] ?? null;
    const decoded = decodeBody(response.body, contentType);

    return {
      url: startUrl,
      finalUrl: current,
      status: response.status,
      ok: response.status >= 200 && response.status < 300,
      depth: 0,
      headers: response.headers,
      contentType,
      charset: decoded.charset,
      body: decoded.text,
      bytes: response.body.length,
      truncated: response.truncated,
      ttfbMs: response.ttfbMs,
      redirects,
      ...(response.tls ? { tls: response.tls } : {}),
    };
  }

  throw new CrawlFetchError("redirect", current, new Error("redirect loop"));
}

export { errorMessage };
