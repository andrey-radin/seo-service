import { metrikaDaily, webmasterHosts, webmasterRegions, type FetchLike } from "@seo/integrations";
import type { ProjectCredentialProvider, ProjectRegionInfo } from "@seo/db";

export type ConnectionStatus = "ok" | "no_rights" | "broken";

export interface ConnectionCheck {
  status: ConnectionStatus;
  message: string;
  webmasterHostId?: string | null;
  metrikaCounterId?: string | null;
  hosts?: Array<{ hostId: string; verified: boolean }>;
}

function noRights(error: string | undefined): boolean {
  return /403|no_rights|HOST_NOT_VERIFIED|application scopes|forbidden/i.test(error ?? "");
}

function dayOffset(days: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

/** Read-only test-connection; не меняет настройки в Яндексе. */
export async function testProjectConnection(
  provider: ProjectCredentialProvider,
  token: string,
  opts: { webmasterHostId?: string | null; metrikaCounterId?: string | null; fetchImpl?: FetchLike } = {},
): Promise<ConnectionCheck> {
  const t = token.trim();
  if (!t) return { status: "broken", message: "Нужен OAuth-токен" };

  if (provider === "yandex_webmaster") {
    const result = await webmasterHosts({ token: t, ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}) });
    if (!result.ok) return { status: noRights(result.error) ? "no_rights" : "broken", message: result.error ?? "Вебмастер недоступен" };
    const hosts = ((result.data as { hosts?: Array<{ hostId?: string; verified?: boolean }> })?.hosts ?? [])
      .map((h) => ({ hostId: String(h.hostId ?? ""), verified: Boolean(h.verified) }))
      .filter((h) => h.hostId);
    let webmasterHostId = opts.webmasterHostId ?? null;
    if (!webmasterHostId && hosts.length === 1) webmasterHostId = hosts[0]?.hostId ?? null;
    if (webmasterHostId && !hosts.some((h) => h.hostId === webmasterHostId)) {
      return { status: "no_rights", message: "Хост не найден в аккаунте Вебмастера", hosts };
    }
    return { status: "ok", message: `Вебмастер доступен: ${hosts.length} хостов`, webmasterHostId, hosts };
  }

  // yandex_metrika
  const counterId = (opts.metrikaCounterId ?? "").trim();
  if (!counterId) return { status: "broken", message: "Нужен metrika_counter_id" };
  const result = await metrikaDaily({
    token: t,
    counterId,
    startDate: dayOffset(1),
    endDate: dayOffset(1),
    ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
  });
  if (!result.ok) return { status: noRights(result.error) ? "no_rights" : "broken", message: result.error ?? "Метрика недоступна", metrikaCounterId: counterId };
  return { status: "ok", message: "Метрика доступна", metrikaCounterId: counterId };
}

// --- Привязка региона (GAP-04 / F-T1-17) ---

export type RegionBindingStatus = "bound" | "project_setting" | "unbound" | "unavailable";

export interface RegionBindingCard {
  /**
   * `bound` — регион из настроек проекта подтверждён справочником /pro/regions;
   * `project_setting` — регион задан, но справочник недоступен или его не содержит;
   * `unbound` — регион не задан, справочник доступен (можно выбрать);
   * `unavailable` — ни того, ни другого.
   */
  status: RegionBindingStatus;
  region: string | null;
  regionName: string | null;
  /** true — регион подтверждён справочником Вебмастера. */
  validated: boolean;
  /** Справочник /pro/regions (пуст, если недоступен). */
  availableRegions: Array<{ id: number; name: string }>;
  reason: string | null;
  checkedAt: string;
}

/**
 * Карточка привязки региона для настроек проекта.
 *
 * `/regions/` в API v4 нет (404), в `GET /hosts/{id}` поля региона нет — поэтому
 * источник истины настройки проекта (`wordstatRegion` / `settings.region`), а
 * `/pro/regions` служит справочником для валидации. Пустой список или 403
 * (нет PRO-доступа) — честный отказ, а не «регионов нет».
 */
export async function buildRegionBinding(input: {
  region: ProjectRegionInfo | null;
  token?: string | null;
  hostId?: string | null;
  fetchImpl?: FetchLike;
}): Promise<RegionBindingCard> {
  const checkedAt = new Date().toISOString();
  const configured = [
    ...new Set([
      ...(input.region?.wordstatRegion ? [input.region.wordstatRegion] : []),
      ...(input.region?.settingsRegions ?? []),
    ]),
  ];
  const selected = configured[0] ?? null;

  let availableRegions: Array<{ id: number; name: string }> = [];
  let referenceError: string | null = null;
  if (input.token && input.hostId) {
    const reference = await webmasterRegions({
      token: input.token,
      hostId: input.hostId,
      ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
    });
    if (reference.ok) {
      availableRegions = ((reference.data as { regions?: Array<{ id: number; name: string }> })?.regions ?? [])
        .filter((region) => region.id > 0 && region.name.length > 0);
    } else {
      referenceError = reference.error ?? "справочник регионов недоступен";
    }
  }

  const match = selected ? availableRegions.find((region) => String(region.id) === selected) ?? null : null;

  if (match) {
    return { status: "bound", region: selected, regionName: match.name, validated: true, availableRegions, reason: null, checkedAt };
  }
  if (selected) {
    const reason = referenceError
      ? `Справочник Вебмастера недоступен: ${referenceError}; привязка взята из настроек проекта`
      : `Регион ${selected} не найден в справочнике /pro/regions`;
    return { status: "project_setting", region: selected, regionName: null, validated: false, availableRegions, reason, checkedAt };
  }
  if (availableRegions.length > 0) {
    return { status: "unbound", region: null, regionName: null, validated: false, availableRegions, reason: null, checkedAt };
  }
  return {
    status: "unavailable",
    region: null,
    regionName: null,
    validated: false,
    availableRegions: [],
    reason: referenceError ?? "Вебмастер не подключён: нужны OAuth-токен и host_id",
    checkedAt,
  };
}

