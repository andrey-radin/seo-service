import { describe, expect, it } from "vitest";
import {
  createGoogleAccessTokenProvider,
  exchangeGoogleRefreshToken,
  isGoogleHttpUnauthorized,
} from "./google-oauth";
import type { FetchLike, FetchResponse } from "./http";

function jsonResponse(body: unknown, status = 200): FetchResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() {
      return JSON.stringify(body);
    },
    async json() {
      return body;
    },
  };
}

interface Call {
  url: string;
  init?: RequestInit;
}

function routerFetch(
  route: (call: Call) => FetchResponse,
): { fetchImpl: FetchLike; calls: Call[] } {
  const calls: Call[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    const call: Call = { url, ...(init ? { init } : {}) };
    calls.push(call);
    return route(call);
  };
  return { fetchImpl, calls };
}

describe("exchangeGoogleRefreshToken", () => {
  it("отправляет grant_type=refresh_token и возвращает токены", async () => {
    const { fetchImpl, calls } = routerFetch(() =>
      jsonResponse({ access_token: "new-access", refresh_token: "rotated", expires_in: 1800 }),
    );
    const outcome = await exchangeGoogleRefreshToken({
      clientId: "cid",
      clientSecret: "csecret",
      refreshToken: "rtoken",
      fetchImpl,
    });
    expect(outcome).toEqual({
      ok: true,
      accessToken: "new-access",
      refreshToken: "rotated",
      expiresIn: 1800,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toContain("oauth2.googleapis.com/token");
    const body = String(calls[0]?.init?.body ?? "");
    expect(body).toContain("grant_type=refresh_token");
    expect(body).toContain("client_id=cid");
    expect(body).toContain("refresh_token=rtoken");
  });

  it("invalid_grant возвращает ошибку без утечки секретов", async () => {
    const { fetchImpl } = routerFetch(() =>
      jsonResponse({ error: "invalid_grant", error_description: "Bad Request" }, 400),
    );
    const outcome = await exchangeGoogleRefreshToken({
      clientId: "cid",
      clientSecret: "super-secret-value",
      refreshToken: "rtoken",
      fetchImpl,
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error("unreachable");
    expect(outcome.invalidGrant).toBe(true);
    expect(outcome.error).toContain("invalid_grant");
    expect(outcome.error).not.toContain("super-secret-value");
  });

  it("без полного набора кредов не ходит в сеть", async () => {
    const { fetchImpl, calls } = routerFetch(() => jsonResponse({}));
    const outcome = await exchangeGoogleRefreshToken({
      clientId: "",
      clientSecret: "s",
      refreshToken: "r",
      fetchImpl,
    });
    expect(outcome.ok).toBe(false);
    expect(calls).toHaveLength(0);
  });
});

describe("createGoogleAccessTokenProvider", () => {
  it("статический access-токен не требует refresh до 401", async () => {
    const { fetchImpl, calls } = routerFetch(() => jsonResponse({}));
    const provider = createGoogleAccessTokenProvider({
      accessToken: "static",
      refreshToken: "rt",
      clientId: "cid",
      clientSecret: "cs",
      fetchImpl,
    });
    expect(provider.configured).toBe(true);
    expect(provider.canRefresh).toBe(true);
    await expect(provider.getToken()).resolves.toEqual({ ok: true, token: "static", refreshed: false });
    expect(calls).toHaveLength(0);
  });

  it("при HTTP 401 обновляет токен и один раз повторяет вызов", async () => {
    let tokenRequests = 0;
    const { fetchImpl, calls } = (() => {
      const calls: Call[] = [];
      const fetchImpl: FetchLike = async (url, init) => {
        calls.push({ url, ...(init ? { init } : {}) });
        if (String(url).includes("oauth2.googleapis.com")) {
          tokenRequests += 1;
          return jsonResponse({ access_token: `fresh-${tokenRequests}`, expires_in: 3600 });
        }
        return jsonResponse({});
      };
      return { fetchImpl, calls };
    })();
    const provider = createGoogleAccessTokenProvider({
      accessToken: "stale",
      refreshToken: "rt",
      clientId: "cid",
      clientSecret: "cs",
      fetchImpl,
      now: () => 1_000_000,
    });
    const seen: string[] = [];
    const outcome = await provider.run(
      async (token) => {
        seen.push(token);
        return token === "stale"
          ? { ok: false as const, error: "HTTP 401: invalid credentials" }
          : { ok: true as const, value: "done" };
      },
      (result) => !result.ok && isGoogleHttpUnauthorized(result.error),
    );
    expect(outcome).toEqual({ ok: true, result: { ok: true, value: "done" } });
    expect(seen).toEqual(["stale", "fresh-1"]);
    expect(tokenRequests).toBe(1);
    expect(calls.some((call) => call.url.includes("oauth2.googleapis.com"))).toBe(true);
  });

  it("без refresh-токена повтор при 401 не выполняется", async () => {
    const provider = createGoogleAccessTokenProvider({ accessToken: "static" });
    let calls = 0;
    const outcome = await provider.run(
      async () => {
        calls += 1;
        return { ok: false, error: "HTTP 401" };
      },
      (result) => !result.ok && isGoogleHttpUnauthorized(result.error),
    );
    expect(calls).toBe(1);
    expect(outcome.ok).toBe(true);
  });

  it("кэширует токен до истечения и обновляет после expires_in", async () => {
    let now = 1_000_000;
    let tokenRequests = 0;
    const { fetchImpl } = routerFetch(() => {
      tokenRequests += 1;
      return jsonResponse({ access_token: `tok-${tokenRequests}`, expires_in: 3600 });
    });
    const provider = createGoogleAccessTokenProvider({
      refreshToken: "rt",
      clientId: "cid",
      clientSecret: "cs",
      fetchImpl,
      now: () => now,
    });
    const first = await provider.getToken();
    const second = await provider.getToken();
    expect(first).toMatchObject({ ok: true, token: "tok-1", refreshed: true });
    expect(second).toMatchObject({ ok: true, token: "tok-1", refreshed: false });
    expect(tokenRequests).toBe(1);

    now += 3_600_000;
    const third = await provider.getToken();
    expect(third).toMatchObject({ ok: true, token: "tok-2", refreshed: true });
    expect(tokenRequests).toBe(2);
  });

  it("параллельные запросы делят один refresh", async () => {
    let tokenRequests = 0;
    const { fetchImpl } = routerFetch(() => {
      tokenRequests += 1;
      return jsonResponse({ access_token: "shared", expires_in: 3600 });
    });
    const provider = createGoogleAccessTokenProvider({
      refreshToken: "rt",
      clientId: "cid",
      clientSecret: "cs",
      fetchImpl,
      now: () => 1_000_000,
    });
    const results = await Promise.all([provider.getToken(), provider.getToken(), provider.getToken()]);
    expect(results.every((result) => result.ok && result.token === "shared")).toBe(true);
    expect(tokenRequests).toBe(1);
  });

  it("ошибка refresh возвращается как отказ, без падения", async () => {
    const { fetchImpl } = routerFetch(() =>
      jsonResponse({ error: "invalid_grant", error_description: "Token has been expired or revoked." }, 400),
    );
    const provider = createGoogleAccessTokenProvider({
      refreshToken: "rt",
      clientId: "cid",
      clientSecret: "cs",
      fetchImpl,
    });
    const result = await provider.getToken();
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.error).toContain("invalid_grant");
  });

  it("без настроек отдаёт явную ошибку", async () => {
    const provider = createGoogleAccessTokenProvider({});
    expect(provider.configured).toBe(false);
    const result = await provider.getToken();
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.error).toContain("GSC_REFRESH_TOKEN");
  });

  it("инвалидированный статический токен без refresh больше не используется", async () => {
    const provider = createGoogleAccessTokenProvider({ accessToken: "static" });
    await expect(provider.getToken()).resolves.toEqual({ ok: true, token: "static", refreshed: false });
    provider.invalidate();
    const result = await provider.getToken();
    expect(result.ok).toBe(false);
  });
});
