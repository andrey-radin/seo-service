import { describe, expect, it } from "vitest";
import type { FetchResponse, FetchLike } from "@seo/integrations";
import { buildRegionBinding, testProjectConnection } from "./project-integrations";

function jsonResponse(body: unknown, status = 200): FetchResponse {
  return { ok: status >= 200 && status < 300, status, async text() { return JSON.stringify(body); }, async json() { return body; } };
}

const webmasterFetch: FetchLike = async (url) => {
  if (String(url).endsWith("/user/")) return jsonResponse({ user_id: 42 });
  return jsonResponse({ hosts: [{ host_id: "https:example.ru:443", unicode_host_url: "https://example.ru/", verified: true }] });
};

const metrikaFetch: FetchLike = async () => jsonResponse({ data: [], totals: [0, 0, 0] });

describe("testProjectConnection", () => {
  it("webmaster ok и авто-привязка единственного хоста", async () => {
    const r = await testProjectConnection("yandex_webmaster", "t", { fetchImpl: webmasterFetch });
    expect(r.status).toBe("ok");
    expect(r.webmasterHostId).toBe("https:example.ru:443");
  });

  it("webmaster выбранный хост отсутствует → no_rights", async () => {
    const r = await testProjectConnection("yandex_webmaster", "t", { webmasterHostId: "https:nope.ru:443", fetchImpl: webmasterFetch });
    expect(r.status).toBe("no_rights");
  });

  it("webmaster 403 → no_rights", async () => {
    const fetchImpl: FetchLike = async () => jsonResponse({ error_code: "application scopes" }, 403);
    const r = await testProjectConnection("yandex_webmaster", "t", { fetchImpl });
    expect(r.status).toBe("no_rights");
  });

  it("metrika ok с counterId", async () => {
    const r = await testProjectConnection("yandex_metrika", "t", { metrikaCounterId: "95208675", fetchImpl: metrikaFetch });
    expect(r.status).toBe("ok");
    expect(r.metrikaCounterId).toBe("95208675");
  });

  it("metrika без counterId → broken", async () => {
    const r = await testProjectConnection("yandex_metrika", "t", { fetchImpl: metrikaFetch });
    expect(r.status).toBe("broken");
  });

  it("пустой токен → broken, не throw", async () => {
    const r = await testProjectConnection("yandex_webmaster", "", { fetchImpl: webmasterFetch });
    expect(r.status).toBe("broken");
  });
});

// --- buildRegionBinding (GAP-04) ---

describe("buildRegionBinding", () => {
  const fetchOk: FetchLike = async (url) => {
    if (String(url).endsWith("/user/")) return jsonResponse({ user_id: 42 });
    return jsonResponse({ regions: [{ id: 213, name: "Москва и область" }, { id: 1, name: "Санкт-Петербург" }] });
  };
  const fetch403: FetchLike = async (url) => {
    if (String(url).endsWith("/user/")) return jsonResponse({ user_id: 42 });
    return jsonResponse({ code: "LIMITS_EXCEEDED", message: "PRO limits" }, 403);
  };

  it("bound: регион найден в справочнике → validated=true", async () => {
    const r = await buildRegionBinding({
      region: { wordstatRegion: "213", settingsRegions: [] },
      token: "t",
      hostId: "https:example.ru:443",
      fetchImpl: fetchOk,
    });
    expect(r.status).toBe("bound");
    expect(r.region).toBe("213");
    expect(r.regionName).toBe("Москва и область");
    expect(r.validated).toBe(true);
    expect(r.availableRegions).toHaveLength(2);
    expect(r.reason).toBeNull();
  });

  it("project_setting: справочник недоступен (PRO) → validated=false", async () => {
    const r = await buildRegionBinding({
      region: { wordstatRegion: null, settingsRegions: ["1"] },
      token: "t",
      hostId: "https:example.ru:443",
      fetchImpl: fetch403,
    });
    expect(r.status).toBe("project_setting");
    expect(r.region).toBe("1");
    expect(r.validated).toBe(false);
    expect(r.reason).toMatch(/PRO|PRO-доступ|ограничен/i);
  });

  it("unbound: нет региона, справочник доступен → показываем список", async () => {
    const r = await buildRegionBinding({
      region: { wordstatRegion: null, settingsRegions: [] },
      token: "t",
      hostId: "https:example.ru:443",
      fetchImpl: fetchOk,
    });
    expect(r.status).toBe("unbound");
    expect(r.region).toBeNull();
    expect(r.validated).toBe(false);
    expect(r.availableRegions).toHaveLength(2);
    expect(r.reason).toBeNull();
  });

  it("unavailable: нет токена и региона → unavailable", async () => {
    const r = await buildRegionBinding({
      region: { wordstatRegion: null, settingsRegions: [] },
      token: null,
      hostId: null,
    });
    expect(r.status).toBe("unavailable");
    expect(r.availableRegions).toHaveLength(0);
    expect(r.reason).toBeTruthy();
  });

  it("mismatch: регион в настройках, но не в справочнике → project_setting", async () => {
    const r = await buildRegionBinding({
      region: { wordstatRegion: "999", settingsRegions: [] },
      token: "t",
      hostId: "https:example.ru:443",
      fetchImpl: fetchOk,
    });
    expect(r.status).toBe("project_setting");
    expect(r.region).toBe("999");
    expect(r.validated).toBe(false);
    expect(r.reason).toMatch(/не найден|отсутствует/i);
  });
});
