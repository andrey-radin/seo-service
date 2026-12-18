import { normalizeHostname, registrableDomain } from "@seo/shared";
import type { WebmasterLink } from "@seo/integrations";

/**
 * Ссылочный профиль из Яндекс.Вебмастера (links/external/samples).
 *
 * Вебмастер отдаёт выборку подтверждённых внешних ссылок: source/target URL и
 * даты обнаружения/посещения, без анкоров и rel. Поэтому профиль честно
 * ограничен этими полями, а заметки отчёта говорят о границах источника.
 * Ничего не выдумывается: пустая выборка даёт нули и заметку.
 */

export const BACKLINK_LIMITS = {
  /** Одна страница API v4. */
  pageSize: 100,
  defaultMaxLinks: 500,
  maxLinks: 1_000,
  maxDonors: 50,
  maxTargets: 20,
} as const;

export interface BacklinkDonor {
  domain: string;
  links: number;
  targetUrls: string[];
  firstSeen: string | null;
  lastAccess: string | null;
}

export interface BacklinkProfileReport {
  checkedAt: string;
  projectId: string;
  hostId: string;
  status: "ok" | "unavailable";
  total: number | null;
  fetched: number;
  truncated: boolean;
  uniqueDonors: number;
  newLast30Days: number;
  donors: BacklinkDonor[];
  topTargets: Array<{ url: string; links: number }>;
  byMonth: Array<{ month: string; links: number }>;
  notes: string[];
}

export interface BacklinkProfileOptions {
  hostId: string;
  total?: number | null;
  maxLinks: number;
  status?: "ok" | "unavailable";
  now?: () => Date;
  notes?: readonly string[];
}

function hostOf(raw: string): string | null {
  try {
    const url = raw.includes("://") ? new URL(raw) : new URL(`https://${raw}`);
    const host = normalizeHostname(url.hostname);
    return host || null;
  } catch {
    return null;
  }
}

/** Регистрируемый домен донора: поддомены одного сайта не размножают профиль. */
export function donorOf(sourceUrl: string): string | null {
  const host = hostOf(sourceUrl);
  if (!host) return null;
  return registrableDomain(host) ?? host;
}

export function buildBacklinkProfile(
  projectId: string,
  links: readonly WebmasterLink[],
  options: BacklinkProfileOptions,
): BacklinkProfileReport {
  const now = options.now?.() ?? new Date();
  const monthAgo = new Date(now.getTime() - 30 * 86_400_000).toISOString().slice(0, 10);

  const donors = new Map<string, {
    links: number;
    targets: Set<string>;
    firstSeen: string | null;
    lastAccess: string | null;
  }>();
  const targets = new Map<string, number>();
  const months = new Map<string, number>();
  let newLast30Days = 0;

  for (const link of links) {
    const donor = donorOf(link.sourceUrl);
    if (!donor) continue;
    const entry = donors.get(donor) ?? {
      links: 0,
      targets: new Set<string>(),
      firstSeen: null,
      lastAccess: null,
    };
    entry.links += 1;
    if (link.targetUrl) entry.targets.add(link.targetUrl);
    if (link.discoveryDate) {
      if (entry.firstSeen === null || link.discoveryDate < entry.firstSeen) {
        entry.firstSeen = link.discoveryDate;
      }
      const month = link.discoveryDate.slice(0, 7);
      months.set(month, (months.get(month) ?? 0) + 1);
      if (link.discoveryDate >= monthAgo) newLast30Days += 1;
    }
    if (link.lastAccessDate && (entry.lastAccess === null || link.lastAccessDate > entry.lastAccess)) {
      entry.lastAccess = link.lastAccessDate;
    }
    donors.set(donor, entry);
    if (link.targetUrl) targets.set(link.targetUrl, (targets.get(link.targetUrl) ?? 0) + 1);
  }

  const donorRows: BacklinkDonor[] = [...donors.entries()]
    .map(([domain, entry]) => ({
      domain,
      links: entry.links,
      targetUrls: [...entry.targets].slice(0, 5),
      firstSeen: entry.firstSeen,
      lastAccess: entry.lastAccess,
    }))
    .sort((left, right) => right.links - left.links || left.domain.localeCompare(right.domain))
    .slice(0, BACKLINK_LIMITS.maxDonors);

  const total = options.total ?? null;
  const truncated = total !== null && links.length < total;
  const notes: string[] = [
    "Вебмастер отдаёт выборку внешних ссылок (samples) без анкоров и rel — это граница источника",
    "донор определяется по регистрируемому домену source URL",
    ...(options.notes ?? []),
  ];
  if (links.length === 0) notes.push("внешних ссылок не получено: проверьте host_id/токен или отсутствие ссылок");
  if (truncated) notes.push(`получено ${links.length} из ${total} ссылок — профиль неполный`);
  if (options.status === "unavailable") notes.push("источник недоступен: Вебмастер не подключён");
  if (!links.some((link) => link.discoveryDate)) notes.push("даты обнаружения пусты — динамика по месяцам не построена");

  return {
    checkedAt: now.toISOString(),
    projectId,
    hostId: options.hostId,
    status: options.status ?? "ok",
    total,
    fetched: links.length,
    truncated,
    uniqueDonors: donors.size,
    newLast30Days,
    donors: donorRows,
    topTargets: [...targets.entries()]
      .map(([url, count]) => ({ url, links: count }))
      .sort((left, right) => right.links - left.links || left.url.localeCompare(right.url))
      .slice(0, BACKLINK_LIMITS.maxTargets),
    byMonth: [...months.entries()]
      .map(([month, count]) => ({ month, links: count }))
      .sort((left, right) => left.month.localeCompare(right.month)),
    notes,
  };
}

function csvField(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

export function buildBacklinkProfileCsv(report: BacklinkProfileReport): string {
  const header = ["donor", "links", "targets", "first_seen", "last_access"];
  const rows = report.donors.map((donor) => [
    donor.domain,
    String(donor.links),
    String(donor.targetUrls.length),
    donor.firstSeen ?? "",
    donor.lastAccess ?? "",
  ]);
  return [header, ...rows].map((row) => row.map(csvField).join(",")).join("\n") + "\n";
}
