import { describe, expect, it } from "vitest";
import {
  SsrfError,
  assertOutboundHttpUrl,
  assertResolvedAddresses,
  isBlockedHostname,
  isBlockedIp,
} from "./ssrf";

describe("assertOutboundHttpUrl", () => {
  it("разрешает обычные публичные домены", () => {
    expect(assertOutboundHttpUrl("https://example.com/page").hostname).toBe("example.com");
    expect(assertOutboundHttpUrl("http://example.com").protocol).toBe("http:");
  });

  it("блокирует localhost и служебные суффиксы", () => {
    expect(() => assertOutboundHttpUrl("http://localhost/")).toThrow(SsrfError);
    expect(() => assertOutboundHttpUrl("http://printer.local/")).toThrow(SsrfError);
    expect(() => assertOutboundHttpUrl("http://metadata.google.internal/")).toThrow(SsrfError);
  });

  it("блокирует приватные IP-литералы", () => {
    expect(() => assertOutboundHttpUrl("http://127.0.0.1/")).toThrow(SsrfError);
    expect(() => assertOutboundHttpUrl("http://10.0.0.1/")).toThrow(SsrfError);
    expect(() => assertOutboundHttpUrl("http://192.168.1.1/")).toThrow(SsrfError);
    expect(() => assertOutboundHttpUrl("http://[::1]/")).toThrow(SsrfError);
  });

  it("allowlist админа снимает блок для внутренних стендов", () => {
    expect(
      assertOutboundHttpUrl("http://127.0.0.1:8080/", { internalAllowlist: ["127.0.0.1"] }).port,
    ).toBe("8080");
  });

  it("блокирует нестандартные порты, креды в URL и не-HTTP схемы", () => {
    expect(() => assertOutboundHttpUrl("http://example.com:22/")).toThrow(SsrfError);
    expect(() => assertOutboundHttpUrl("https://user:pass@example.com/")).toThrow(SsrfError);
    expect(() => assertOutboundHttpUrl("file:///etc/passwd")).toThrow(SsrfError);
    expect(() => assertOutboundHttpUrl("ftp://example.com/")).toThrow(SsrfError);
  });
});

describe("assertResolvedAddresses", () => {
  it("возвращает публичные адреса", () => {
    expect(
      assertResolvedAddresses({ hostname: "example.com", addresses: ["93.184.216.34"] }),
    ).toEqual(["93.184.216.34"]);
  });

  it("fail-closed: любой приватный адрес блокирует хост", () => {
    expect(() =>
      assertResolvedAddresses({ hostname: "evil.test", addresses: ["93.184.216.34", "10.0.0.1"] }),
    ).toThrow(SsrfError);
  });

  it("пустой резолв — ошибка", () => {
    expect(() => assertResolvedAddresses({ hostname: "void.test", addresses: [] })).toThrow(SsrfError);
  });

  it("allowlist пропускает резолв внутреннего хоста", () => {
    expect(
      assertResolvedAddresses(
        { hostname: "127.0.0.1", addresses: ["127.0.0.1"] },
        { internalAllowlist: ["127.0.0.1"] },
      ),
    ).toEqual(["127.0.0.1"]);
  });
});

describe("isBlockedHostname / isBlockedIp", () => {
  it("различает hostname и IP", () => {
    expect(isBlockedHostname("example.com")).toBe(false);
    expect(isBlockedHostname("example.lan")).toBe(true);
    expect(isBlockedIp("8.8.8.8")).toBe(false);
    expect(isBlockedIp("169.254.169.254")).toBe(true);
  });
});
