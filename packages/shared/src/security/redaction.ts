/**
 * Redaction (ТЗ §8): Cookie/Set-Cookie/Authorization/токены/query-секреты
 * вычищаются из evidence и логов ДО сохранения.
 */

export const REDACTED = "[redacted]";

const SECRET_HEADER_PATTERNS: readonly RegExp[] = [
  /^cookie$/i,
  /^set-cookie$/i,
  /^authorization$/i,
  /^proxy-authorization$/i,
  /^www-authenticate$/i,
  /^x-api-key$/i,
  /^x-auth-token$/i,
  /^x-csrf-token$/i,
  /^x-xsrf-token$/i,
  /^api-key$/i,
  /^x-yandex-/i,
  /^oc-session$/i,
  /^x-opencode-session$/i,
];

const SECRET_QUERY_PARAMS: ReadonlySet<string> = new Set([
  "access_token",
  "refresh_token",
  "id_token",
  "token",
  "api_key",
  "apikey",
  "key",
  "secret",
  "client_secret",
  "password",
  "passwd",
  "pwd",
  "signature",
  "sig",
  "code",
  "state",
  "session",
  "sessionid",
  "auth",
  "authorization",
  "key_id",
  "folderid",
]);

const SECRET_KEY_PATTERN = /(passw|secret|token|authorization|cookie|api[_-]?key|private[_-]?key|credential|ciphertext)/i;

export function isSecretHeader(name: string): boolean {
  return SECRET_HEADER_PATTERNS.some((pattern) => pattern.test(name.trim()));
}

export function redactHeaders(headers: Record<string, string | string[] | undefined>): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    result[name] = isSecretHeader(name) ? REDACTED : Array.isArray(value) ? value.join(", ") : value;
  }
  return result;
}

export function redactUrl(rawUrl: string): string {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return rawUrl;
  }
  let changed = false;
  for (const name of [...url.searchParams.keys()]) {
    if (SECRET_QUERY_PARAMS.has(name.toLowerCase())) {
      url.searchParams.set(name, REDACTED);
      changed = true;
    }
  }
  if (url.username || url.password) {
    url.username = "";
    url.password = "";
    changed = true;
  }
  return changed ? url.toString() : rawUrl;
}

/**
 * Глубокая редакция JSON-подобных данных. Ограничения по глубине/размеру,
 * чтобы не раздувать память на больших evidence.
 */
export function redactDeep(value: unknown, depth = 0, seen = new WeakSet<object>()): unknown {
  if (depth > 12) return "[truncated]";
  if (value === null || typeof value !== "object") return value;
  if (seen.has(value)) return "[circular]";
  seen.add(value);

  if (Array.isArray(value)) {
    return value.slice(0, 5000).map((item) => redactDeep(item, depth + 1, seen));
  }

  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (SECRET_KEY_PATTERN.test(key)) {
      result[key] = REDACTED;
    } else if (key.toLowerCase() === "url" && typeof item === "string") {
      result[key] = redactUrl(item);
    } else {
      result[key] = redactDeep(item, depth + 1, seen);
    }
  }
  return result;
}

export interface RedirectHop {
  url: string;
  status: number;
  headers: Record<string, string>;
}

export function redactRedirectChain(hops: readonly RedirectHop[]): RedirectHop[] {
  return hops.map((hop) => ({
    url: redactUrl(hop.url),
    status: hop.status,
    headers: redactHeaders(hop.headers),
  }));
}

/** Тест-хелпер: не пропускать секреты в JSON-ответах API. */
export function findSecretLikeKeys(value: unknown, path = "$"): string[] {
  const found: string[] = [];
  if (value === null || typeof value !== "object") return found;
  if (Array.isArray(value)) {
    value.forEach((item, index) => found.push(...findSecretLikeKeys(item, `${path}[${index}]`)));
    return found;
  }
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (SECRET_KEY_PATTERN.test(key)) found.push(`${path}.${key}`);
    found.push(...findSecretLikeKeys(item, `${path}.${key}`));
  }
  return found;
}
