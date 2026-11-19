/**
 * SSRF-защита для ВСЕХ outbound-запросов (ТЗ §8):
 * блок private/LAN/link-local/metadata, DNS-pinning, повторная проверка каждого redirect.
 */
import { isIP } from "node:net";

export class SsrfError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SsrfError";
  }
}

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "metadata",
  "metadata.google.internal",
  "instance-data",
  "169.254.169.254",
]);

const BLOCKED_HOST_SUFFIXES = [".localhost", ".local", ".internal", ".home.arpa", ".lan", ".intranet"];

export function isBlockedHostname(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/\.$/, "");
  if (!host) return true;
  if (BLOCKED_HOSTNAMES.has(host)) return true;
  return BLOCKED_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

function parseIpv4(ip: string): number[] | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const value = Number(part);
    if (value < 0 || value > 255) return null;
    octets.push(value);
  }
  return octets;
}

function isBlockedIpv4(octets: number[]): boolean {
  const [a = 0, b = 0] = octets;
  if (a === 0) return true; // "this" network
  if (a === 10) return true; // private
  if (a === 127) return true; // loopback
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a === 169 && b === 254) return true; // link-local + metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // private
  if (a === 192 && b === 168) return true; // private
  if (a === 192 && b === 0) return true; // IETF protocol assignments
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a >= 224) return true; // multicast/reserved/broadcast
  return false;
}

function expandIpv6(ip: string): number[] | null {
  const normalized = ip.trim().toLowerCase();
  if (!normalized.includes(":")) return null;

  const withMapped = normalized.replace(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/, (_, v4: string) => {
    const octets = parseIpv4(v4);
    if (!octets) return normalized;
    const high = ((octets[0] ?? 0) << 8) | (octets[1] ?? 0);
    const low = ((octets[2] ?? 0) << 8) | (octets[3] ?? 0);
    return `::ffff:${high.toString(16)}:${low.toString(16)}`;
  });

  const [headPart, tailPart] = withMapped.split("::");
  const head = headPart ? headPart.split(":") : [];
  const tail = tailPart ? tailPart.split(":") : [];
  if (headPart !== undefined && tailPart !== undefined && head.length + tail.length > 8) return null;

  const groups: number[] = [];
  const headValues = head.filter(Boolean).map((group) => Number.parseInt(group, 16));
  const tailValues = tail.filter(Boolean).map((group) => Number.parseInt(group, 16));
  if ([...headValues, ...tailValues].some((value) => Number.isNaN(value))) return null;

  if (tailPart === undefined) {
    if (headValues.length !== 8) return null;
    return headValues;
  }
  const zeros = new Array<number>(8 - headValues.length - tailValues.length).fill(0);
  groups.push(...headValues, ...zeros, ...tailValues);
  return groups.length === 8 ? groups : null;
}

function isBlockedIpv6(groups: number[]): boolean {
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0] = groups;
  const allZero = groups.every((group) => group === 0);
  if (allZero) return true; // ::
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && groups[6] === 0 && groups[7] === 1) {
    return true; // ::1
  }
  if ((g0 & 0xfe00) === 0xfc00) return true; // ULA fc00::/7
  if ((g0 & 0xffc0) === 0xfe80) return true; // link-local fe80::/10
  if ((g0 & 0xff00) === 0xff00) return true; // multicast
  // IPv4-mapped ::ffff:a.b.c.d
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
    const octets = [groups[6]! >> 8, groups[6]! & 0xff, groups[7]! >> 8, groups[7]! & 0xff];
    return isBlockedIpv4(octets);
  }
  return false;
}

export function isBlockedIp(ip: string): boolean {
  const value = ip.trim();
  const v4 = parseIpv4(value);
  if (v4) return isBlockedIpv4(v4);
  const v6 = expandIpv6(value);
  if (v6) return isBlockedIpv6(v6);
  // Неизвестный формат — fail-closed.
  return true;
}

export interface UrlPolicyOptions {
  /** Внутренний allowlist админа; по умолчанию пуст (fail-closed). */
  internalAllowlist?: readonly string[];
  allowedPorts?: readonly number[];
}

const DEFAULT_ALLOWED_PORTS = [80, 443, 8080, 8443] as const;

export function assertOutboundHttpUrl(rawUrl: string, options: UrlPolicyOptions = {}): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new SsrfError("Invalid URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new SsrfError(`Blocked protocol: ${url.protocol}`);
  }
  if (url.username || url.password) {
    throw new SsrfError("Credentials in URL are forbidden");
  }
  const allowlist = options.internalAllowlist ?? [];
  const allowed = allowlist.some((entry) => entry.toLowerCase() === url.hostname.toLowerCase());
  if (isBlockedHostname(url.hostname) && !allowed) {
    throw new SsrfError(`Blocked hostname: ${url.hostname}`);
  }
  const ports = options.allowedPorts ?? DEFAULT_ALLOWED_PORTS;
  const port = url.port ? Number(url.port) : url.protocol === "https:" ? 443 : 80;
  if (!ports.includes(port)) {
    throw new SsrfError(`Blocked port: ${port}`);
  }
  // IP-литерал в URL проверяем сразу; доменные имена валидируются по
  // резолву (assertResolvedAddresses), иначе любой hostname был бы «unknown».
  const ipLiteral = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(ipLiteral) !== 0 && isBlockedIp(ipLiteral) && !allowed) {
    throw new SsrfError(`Blocked IP literal: ${url.hostname}`);
  }
  return url;
}

export interface ResolvedHost {
  hostname: string;
  addresses: readonly string[];
}

/**
 * DNS-pinning: резолвим ОДИН раз, проверяем все адреса, коннектимся только к проверенному.
 * Вызывается на каждом redirect (§8).
 */
export function assertResolvedAddresses(resolved: ResolvedHost, options: UrlPolicyOptions = {}): string[] {
  if (resolved.addresses.length === 0) {
    throw new SsrfError(`No addresses resolved for ${resolved.hostname}`);
  }
  const allowlist = options.internalAllowlist ?? [];
  const allowed = allowlist.some((entry) => entry.toLowerCase() === resolved.hostname.toLowerCase());
  if (allowed) return [...resolved.addresses];

  const blocked = resolved.addresses.filter((address) => isBlockedIp(address));
  if (blocked.length > 0) {
    throw new SsrfError(
      `Host ${resolved.hostname} resolves to blocked address ${blocked[0]} (all addresses must be public)`,
    );
  }
  return [...resolved.addresses];
}

/** Хост-scoped авторизованный краул: auth не передаётся off-host (§8). */
export function assertHostScopedAuth(requestUrl: string, authHost: string): void {
  let url: URL;
  try {
    url = new URL(requestUrl);
  } catch {
    throw new SsrfError("Invalid URL");
  }
  if (url.hostname.toLowerCase() !== authHost.toLowerCase()) {
    throw new SsrfError(`Auth credentials are host-scoped and must not be sent to ${url.hostname}`);
  }
}
