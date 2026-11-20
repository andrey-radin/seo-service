import { describe, expect, it } from "vitest";
import type { FetchLike, FetchResponse } from "./http";
import { lookupRdapRegistration, lookupWaybackFirstCapture } from "./domain-facts";

/** F-T2-06: RDAP и Wayback на мок-fetch (без сети). */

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

interface Captured {
  url: string;
  init?: RequestInit;
}

function capture(response: FetchResponse): { fetchImpl: FetchLike; calls: Captured[] } {
  const calls: Captured[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push({ url, ...(init ? { init } : {}) });
    return response;
  };
  return { fetchImpl, calls };
}

describe("lookupRdapRegistration", () => {
  it("берёт дату из события registration и просит RDAP-JSON", async () => {
    const { fetchImpl, calls } = capture(
      jsonResponse({
        ldhName: "EXAMPLE.COM",
        events: [
          { eventAction: "expiration", eventDate: "2027-08-13T04:00:00Z" },
          { eventAction: "registration", eventDate: "1995-08-14T04:00:00Z" },
        ],
      }),
    );
    const outcome = await lookupRdapRegistration("example.com", { fetchImpl });
    expect(outcome).toEqual({
      ok: true,
      createdAt: "1995-08-14T04:00:00.000Z",
      detail: null,
    });
    expect(calls[0]?.url).toBe("https://rdap.org/domain/example.com");
    const headers = calls[0]?.init?.headers as Record<string, string>;
    expect(headers.accept).toContain("application/rdap+json");
  });

  it("404 — домен не найден, это не ошибка транспорта", async () => {
    const outcome = await lookupRdapRegistration("nope.invalid", {
      fetchImpl: capture(jsonResponse({ errorCode: 404 }, 404)).fetchImpl,
    });
    expect(outcome).toEqual({ ok: true, createdAt: null, detail: "домен не найден в RDAP" });
  });

  it("нет события registration — null с пояснением, а не выдуманная дата", async () => {
    const outcome = await lookupRdapRegistration("example.com", {
      fetchImpl: capture(jsonResponse({ events: [{ eventAction: "last changed" }] })).fetchImpl,
    });
    expect(outcome).toMatchObject({ ok: true, createdAt: null });
    if (!outcome.ok) throw new Error("unreachable");
    expect(outcome.detail).toContain("registration");
  });

  it("сетевая ошибка возвращается как error", async () => {
    const fetchImpl: FetchLike = async () => {
      throw new Error("ECONNRESET");
    };
    const outcome = await lookupRdapRegistration("example.com", { fetchImpl });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error("unreachable");
    expect(outcome.error).toContain("ECONNRESET");
  });
});

describe("lookupWaybackFirstCapture", () => {
  it("первый CDX-таймстемп превращается в дату", async () => {
    const { fetchImpl, calls } = capture(jsonResponse([["timestamp"], ["20020120142510"]]));
    const outcome = await lookupWaybackFirstCapture("example.com", { fetchImpl });
    expect(outcome).toEqual({ ok: true, firstCapture: "2002-01-20", detail: null });
    expect(calls[0]?.url).toContain("url=example.com");
    expect(calls[0]?.url).toContain("output=json");
  });

  it("пустой CDX — «копий нет», а не ошибка", async () => {
    const outcome = await lookupWaybackFirstCapture("example.com", {
      fetchImpl: capture(jsonResponse([])).fetchImpl,
    });
    expect(outcome).toMatchObject({ ok: true, firstCapture: null });
    if (!outcome.ok) throw new Error("unreachable");
    expect(outcome.detail).toContain("нет сохранённых копий");
  });

  it("неожиданный формат не выдаётся за дату", async () => {
    const outcome = await lookupWaybackFirstCapture("example.com", {
      fetchImpl: capture(jsonResponse([["timestamp"], ["not-a-stamp"]])).fetchImpl,
    });
    expect(outcome).toMatchObject({ ok: true, firstCapture: null });
  });
});
