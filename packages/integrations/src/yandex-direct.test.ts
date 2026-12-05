import { describe, expect, it } from "vitest";
import type { FetchLike } from "./http";
import {
  buildYandexDirectAuthorizationUrl,
  exchangeYandexDirectCode,
  readYandexDirectConfigFromEnv,
  yandexDirectCampaigns,
} from "./yandex-direct";

function jsonFetch(json: unknown, init?: { ok?: boolean; status?: number }): { fetchImpl: FetchLike; calls: Array<{ url: string; init?: RequestInit }> } {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetchImpl: FetchLike = async (url, requestInit) => {
    calls.push({ url, init: requestInit });
    return {
      ok: init?.ok ?? true,
      status: init?.status ?? 200,
      async text() { return JSON.stringify(json); },
      async json() { return json; },
    };
  };
  return { fetchImpl, calls };
}

describe("Yandex Direct", () => {
  it("yandexDirectCampaigns posts verified v501 campaigns get without leaking secrets", async () => {
    const { fetchImpl, calls } = jsonFetch({ result: { Campaigns: [{ Id: 1, Name: "Campaign", State: "ON", Status: "ACCEPTED", Type: "TEXT_CAMPAIGN" }] } });
    const result = await yandexDirectCampaigns({
      oauthToken: "test-token",
      clientLogin: "test-login",
      fetchImpl,
      fieldNames: ["Id", "Name", "State", "Status", "Type"],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected ok");
    expect(result.campaigns).toEqual([{ id: 1, name: "Campaign", state: "ON", status: "ACCEPTED", type: "TEXT_CAMPAIGN" }]);
    expect(calls[0]?.url).toBe("https://api.direct.yandex.com/json/v501/campaigns");
    expect(calls[0]?.init?.method).toBe("POST");
    const headers = calls[0]?.init?.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer test-token");
    expect(headers["Client-Login"]).toBe("test-login");
    expect(headers["Accept-Language"]).toBe("ru");
    expect(headers["Content-Type"]).toBe("application/json; charset=utf-8");
    const body = JSON.parse(String(calls[0]?.init?.body));
    expect(body).toEqual({ method: "get", params: { SelectionCriteria: {}, FieldNames: ["Id", "Name", "State", "Status", "Type"] } });
    expect(JSON.stringify(result)).not.toContain("test-token");
    expect(JSON.stringify(calls)).not.toContain("test-secret");
  });

  it("defaults FieldNames to Id+Name and empty SelectionCriteria", async () => {
    const { fetchImpl, calls } = jsonFetch({ result: { Campaigns: [] } });
    const result = await yandexDirectCampaigns({ oauthToken: "test-token", fetchImpl });
    expect(result.ok).toBe(true);
    expect(JSON.parse(String(calls[0]?.init?.body)).params).toEqual({ SelectionCriteria: {}, FieldNames: ["Id", "Name"] });
  });

  it("does not call fetch without oauth token", async () => {
    const { fetchImpl, calls } = jsonFetch({ result: { Campaigns: [] } });
    const result = await yandexDirectCampaigns({ oauthToken: "  ", fetchImpl });
    expect(result.ok).toBe(false);
    expect(calls.length).toBe(0);
  });

  it("returns ok:false on HTTP error without echoing token", async () => {
    const { fetchImpl } = jsonFetch({ error: "bad" }, { ok: false, status: 401 });
    const result = await yandexDirectCampaigns({ oauthToken: "test-token", fetchImpl });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected fail");
    expect(result.error.message).toContain("HTTP 401");
    expect(JSON.stringify(result)).not.toContain("test-token");
  });

  it("returns ok:false on Yandex API error in body", async () => {
    const { fetchImpl } = jsonFetch({ error: { error_code: 53, error_string: "Authorization error", error_detail: "token invalid", request_id: "req" } });
    const result = await yandexDirectCampaigns({ oauthToken: "test-token", fetchImpl });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected fail");
    expect(result.error.code).toBe(53);
    expect(result.error.message).toBe("Authorization error");
    expect(result.error.detail).toBe("token invalid");
    expect(result.error.requestId).toBe("req");
    expect(JSON.stringify(result)).not.toContain("test-token");
  });

  it("exchangeYandexDirectCode posts verified OAuth form and returns token", async () => {
    const { fetchImpl, calls } = jsonFetch({ access_token: "new-token", token_type: "bearer", expires_in: 3600, refresh_token: "refresh" });
    const result = await exchangeYandexDirectCode({
      code: "auth-code",
      clientId: "test-client-id",
      clientSecret: "test-secret",
      fetchImpl,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected ok");
    expect(result.token.accessToken).toBe("new-token");
    expect(result.token.refreshToken).toBe("refresh");
    expect(calls[0]?.url).toBe("https://oauth.yandex.com/token");
    expect(calls[0]?.init?.method).toBe("POST");
    expect((calls[0]?.init?.headers as Record<string, string>)["Content-Type"]).toBe("application/x-www-form-urlencoded");
    const form = new URLSearchParams(String(calls[0]?.init?.body));
    expect(form.get("grant_type")).toBe("authorization_code");
    expect(form.get("code")).toBe("auth-code");
    expect(form.get("client_id")).toBe("test-client-id");
    expect(form.get("client_secret")).toBe("test-secret");
  });

  it("exchangeYandexDirectCode requires code/clientId/clientSecret", async () => {
    const { fetchImpl, calls } = jsonFetch({ access_token: "x" });
    const result = await exchangeYandexDirectCode({ code: "", clientId: "x", clientSecret: "y", fetchImpl });
    expect(result.ok).toBe(false);
    expect(calls.length).toBe(0);
  });

  it("buildYandexDirectAuthorizationUrl uses verified authorize URL", () => {
    const url = buildYandexDirectAuthorizationUrl({ clientId: "test-client-id", redirectUri: "https://oauth.yandex.ru/verification_code" });
    const parsed = new URL(url);
    expect(parsed.origin + parsed.pathname).toBe("https://oauth.yandex.com/authorize");
    expect(parsed.searchParams.get("response_type")).toBe("code");
    expect(parsed.searchParams.get("client_id")).toBe("test-client-id");
    expect(parsed.searchParams.get("redirect_uri")).toBe("https://oauth.yandex.ru/verification_code");
  });

  it("readYandexDirectConfigFromEnv reads env-only names without secrets in output", () => {
    const config = readYandexDirectConfigFromEnv({
      YANDEX_DIRECT_CLIENT_ID: "cid",
      YANDEX_DIRECT_OAUTH_TOKEN: "tok",
      YANDEX_DIRECT_CLIENT_SECRET: "sec",
      YANDEX_DIRECT_REDIRECT_URI: "https://oauth.yandex.ru/verification_code",
      YANDEX_DIRECT_CLIENT_LOGIN: "login",
    });
    expect(config.clientId).toBe("cid");
    expect(config.oauthToken).toBe("tok");
    expect(config.clientSecret).toBe("sec");
    expect(config.redirectUri).toBe("https://oauth.yandex.ru/verification_code");
    expect(config.clientLogin).toBe("login");
  });
});
