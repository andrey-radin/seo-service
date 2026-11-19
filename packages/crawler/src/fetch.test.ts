import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import {
  CrawlAbortedError,
  CrawlFetchError,
  DEFAULT_MAX_REDIRECTS,
  fetchPage,
  readTls,
} from "./fetch";
import type { Transport, TransportResponse } from "./types";

function response(
  body: string | Buffer,
  init: { status?: number; headers?: Record<string, string>; ttfbMs?: number } = {},
): TransportResponse {
  const buffer = Buffer.isBuffer(body) ? body : Buffer.from(body, "utf8");
  return {
    status: init.status ?? 200,
    headers: { "content-type": "text/html; charset=utf-8", ...init.headers },
    body: buffer,
    truncated: false,
    ttfbMs: init.ttfbMs ?? 7,
  };
}

/** Фейковый транспорт по карте URL → ответ; undefined = 404. */
function mapTransport(map: Record<string, TransportResponse | undefined>): Transport {
  return async (url) => {
    const found = map[url];
    if (!found) return response("not found", { status: 404, headers: { "content-type": "text/plain" } });
    return found;
  };
}

const resolvePublic = async (): Promise<readonly string[]> => ["93.184.216.34"];

describe("fetchPage", () => {
  it("возвращает статус, TTFB, байты и нормализованный URL", async () => {
    const transport = mapTransport({
      "https://site.test/page?a=1": response("<html>ok</html>", { ttfbMs: 42 }),
    });
    const page = await fetchPage("https://site.test/page?a=1#frag", {
      transport,
      resolveHost: resolvePublic,
    });

    expect(page.url).toBe("https://site.test/page?a=1");
    expect(page.finalUrl).toBe("https://site.test/page?a=1");
    expect(page.status).toBe(200);
    expect(page.ok).toBe(true);
    expect(page.ttfbMs).toBe(42);
    expect(page.bytes).toBe(Buffer.byteLength("<html>ok</html>"));
    expect(page.body).toBe("<html>ok</html>");
    expect(page.charset).toBe("utf-8");
    expect(page.redirects).toEqual([]);
  });

  it("идёт по цепочке redirect'ов", async () => {
    const transport = mapTransport({
      "https://site.test/start": response("", {
        status: 301,
        headers: { location: "/middle" },
      }),
      "https://site.test/middle": response("", {
        status: 302,
        headers: { location: "https://site.test/final" },
      }),
      "https://site.test/final": response("<html>final</html>"),
    });

    const page = await fetchPage("https://site.test/start", {
      transport,
      resolveHost: resolvePublic,
    });

    expect(page.status).toBe(200);
    expect(page.finalUrl).toBe("https://site.test/final");
    expect(page.redirects).toEqual([
      "https://site.test/middle",
      "https://site.test/final",
    ]);
  });

  it("redirect на путь со слэшем не превращается в цикл (/about → /about/)", async () => {
    const transport = mapTransport({
      "https://site.test/about": response("", { status: 301, headers: { location: "/about/" } }),
      "https://site.test/about/": response("<html>about</html>"),
    });

    const page = await fetchPage("https://site.test/about", {
      transport,
      resolveHost: resolvePublic,
    });

    expect(page.status).toBe(200);
    expect(page.finalUrl).toBe("https://site.test/about/");
    expect(page.redirects).toEqual(["https://site.test/about/"]);
  });

  it("падает при превышении лимита redirect'ов", async () => {
    const transport: Transport = async (url) =>
      response("", { status: 302, headers: { location: `${url}/loop` } });

    await expect(
      fetchPage("https://site.test/a", {
        transport,
        resolveHost: resolvePublic,
        maxRedirects: 2,
      }),
    ).rejects.toMatchObject({ name: "CrawlFetchError", kind: "redirect" });
  });

  it("дефолтный лимит redirect'ов — 5", async () => {
    let hops = 0;
    const transport: Transport = async () => {
      hops += 1;
      return response("", { status: 302, headers: { location: `https://site.test/${hops}` } });
    };
    await expect(
      fetchPage("https://site.test/0", { transport, resolveHost: resolvePublic }),
    ).rejects.toBeInstanceOf(CrawlFetchError);
    expect(hops).toBe(DEFAULT_MAX_REDIRECTS + 1);
  });

  it("запрошенный хвостовой слэш уходит на сервер как есть, а не срезается", async () => {
    const requested: string[] = [];
    const transport: Transport = async (url) => {
      requested.push(url);
      return response("<html>about</html>");
    };

    const page = await fetchPage("https://site.test/about/", {
      transport,
      resolveHost: resolvePublic,
    });

    expect(requested).toEqual(["https://site.test/about/"]);
    expect(page.url).toBe("https://site.test/about/");
    expect(page.status).toBe(200);

    const bare = await fetchPage("https://site.test/about", {
      transport,
      resolveHost: resolvePublic,
    });
    expect(requested[1]).toBe("https://site.test/about");
    expect(bare.url).toBe("https://site.test/about");
  });

  it("maxRedirects=0 не следует за редиректом, а отдаёт его как результат", async () => {
    const transport = mapTransport({
      "https://site.test/a": response("", { status: 301, headers: { location: "/b/" } }),
    });

    const page = await fetchPage("https://site.test/a", {
      transport,
      resolveHost: resolvePublic,
      maxRedirects: 0,
    });

    expect(page.status).toBe(301);
    expect(page.headers["location"]).toBe("/b/");
    expect(page.finalUrl).toBe("https://site.test/a");
    expect(page.redirects).toEqual([]);
  });

  it("блокирует localhost на уровне SSRF", async () => {
    const transport = mapTransport({});
    await expect(
      fetchPage("http://localhost/admin", { transport, resolveHost: resolvePublic }),
    ).rejects.toMatchObject({ kind: "ssrf" });
  });

  it("блокирует хост, резолвящийся в приватный адрес", async () => {
    const transport = mapTransport({});
    await expect(
      fetchPage("https://internal.test/", {
        transport,
        resolveHost: async () => ["10.0.0.5"],
      }),
    ).rejects.toMatchObject({ kind: "ssrf" });
  });

  it("декодирует windows-1251 по заголовку", async () => {
    const transport = mapTransport({
      "https://site.test/cp": response(Buffer.from([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2]), {
        headers: { "content-type": "text/html; charset=windows-1251" },
      }),
    });
    const page = await fetchPage("https://site.test/cp", {
      transport,
      resolveHost: resolvePublic,
    });
    expect(page.charset).toBe("windows-1251");
    expect(page.body).toBe("Привет");
  });

  it("не бросает на 404/500 — статус отдаётся вызывающему", async () => {
    const transport = mapTransport({
      "https://site.test/missing": response("nope", { status: 404 }),
      "https://site.test/broken": response("boom", { status: 500 }),
    });
    const missing = await fetchPage("https://site.test/missing", {
      transport,
      resolveHost: resolvePublic,
    });
    const broken = await fetchPage("https://site.test/broken", {
      transport,
      resolveHost: resolvePublic,
    });
    expect(missing.status).toBe(404);
    expect(missing.ok).toBe(false);
    expect(broken.status).toBe(500);
  });

  it("уважает уже отменённый signal", async () => {
    const controller = new AbortController();
    controller.abort();
    const transport = mapTransport({});
    await expect(
      fetchPage("https://site.test/", {
        transport,
        resolveHost: resolvePublic,
        signal: controller.signal,
      }),
    ).rejects.toBeInstanceOf(CrawlAbortedError);
  });
});

describe("fetchPage: node-транспорт", () => {
  const servers: Array<ReturnType<typeof createServer>> = [];

  afterEach(async () => {
    await Promise.all(
      servers.splice(0).map(
        (server) =>
          new Promise<void>((resolve) => {
            server.close(() => resolve());
          }),
      ),
    );
  });

  it("делает реальный GET с редиректом и пиннингом на 127.0.0.1", async () => {
    const server = createServer((req, res) => {
      if (req.url === "/redirect") {
        res.writeHead(302, { location: "/final" });
        res.end();
        return;
      }
      if (req.url === "/final") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end("<html><title>Final</title></html>");
        return;
      }
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("not found");
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;

    const page = await fetchPage(`http://127.0.0.1:${port}/redirect`, {
      internalAllowlist: ["127.0.0.1"],
      allowedPorts: [port],
    });

    expect(page.status).toBe(200);
    expect(page.body).toContain("Final");
    expect(page.redirects).toEqual([`http://127.0.0.1:${port}/final`]);
    expect(page.ttfbMs).toBeGreaterThanOrEqual(0);
  });

  it("пиннит доменное имя на проверенный адрес (lookup с all:true)", async () => {
    const seenHosts: string[] = [];
    const server = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end("<html>pinned</html>");
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;

    const page = await fetchPage(`http://pinned.test:${port}/`, {
      internalAllowlist: ["pinned.test"],
      allowedPorts: [port],
      resolveHost: async (hostname) => {
        seenHosts.push(hostname);
        return ["127.0.0.1"];
      },
    });

    expect(seenHosts).toEqual(["pinned.test"]);
    expect(page.status).toBe(200);
    expect(page.body).toContain("pinned");
  });
});

describe("readTls", () => {
  function socket(cert: Record<string, unknown>, overrides: Record<string, unknown> = {}) {
    return {
      authorized: true,
      authorizationError: null,
      getProtocol: () => "TLSv1.3",
      getPeerCertificate: () => cert,
      ...overrides,
    };
  }

  it("вытаскивает срок, subject/issuer и протокол", () => {
    const validTo = new Date(Date.now() + 10 * 86_400_000).toUTCString();
    const info = readTls(
      socket({
        valid_from: "Sep  1 00:00:00 2026 GMT",
        valid_to: validTo,
        subject: { CN: "site.test" },
        issuer: { O: "Some CA" },
      }),
    );

    expect(info).toMatchObject({
      authorized: true,
      authorizationError: null,
      subject: "site.test",
      issuer: "Some CA",
      protocol: "TLSv1.3",
    });
    expect(info?.daysRemaining).toBeGreaterThanOrEqual(9);
    expect(info?.validTo).toBe(validTo);
  });

  it("сообщает причину отказа проверки сертификата", () => {
    const info = readTls(
      socket(
        { valid_to: "Dec 30 23:59:59 2026 GMT", subject: { CN: "x" }, issuer: { CN: "y" } },
        { authorized: false, authorizationError: "UNABLE_TO_VERIFY_LEAF_SIGNATURE" },
      ),
    );

    expect(info?.authorized).toBe(false);
    expect(info?.authorizationError).toBe("UNABLE_TO_VERIFY_LEAF_SIGNATURE");
  });

  it("без сертификата (не-TLS сокет) возвращает undefined", async () => {
    expect(readTls(undefined)).toBeUndefined();
    expect(readTls({})).toBeUndefined();
    expect(readTls(socket({}))).toBeUndefined();
  });
});
