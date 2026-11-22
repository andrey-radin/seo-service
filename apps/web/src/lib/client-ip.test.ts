import { describe, expect, it } from "vitest";
import { clientIpFromHeader } from "./client-ip";

/**
 * §25 «Admin UI»: IP для audit_log берём из прокси-заголовков.
 * Никакой логики, только аккуратное чтение заголовков.
 */

describe("clientIpFromHeader", () => {
  it("берёт первый адрес из x-forwarded-for", () => {
    const request = new Request("https://example.test/api/admin/users", {
      headers: { "x-forwarded-for": "203.0.113.7, 10.0.0.1" },
    });
    expect(clientIpFromHeader(request)).toBe("203.0.113.7");
  });

  it("падает на x-real-ip, если forwarded нет", () => {
    const request = new Request("https://example.test/api/admin/users", {
      headers: { "x-real-ip": "198.51.100.2" },
    });
    expect(clientIpFromHeader(request)).toBe("198.51.100.2");
  });

  it("возвращает null без заголовков", () => {
    const request = new Request("https://example.test/api/admin/users");
    expect(clientIpFromHeader(request)).toBeNull();
  });
});
