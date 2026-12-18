import { describe, expect, it, vi } from "vitest";
import { CrawlAbortedError } from "./fetch";
import { crawlSite } from "./crawl";
import type { CrawlScopeSpec, Transport, TransportResponse } from "./types";

interface FakePage {
  body: string;
  status?: number;
  contentType?: string;
  fail?: boolean;
}

function html(body: string): FakePage {
  return { body };
}

function buildTransport(pages: Record<string, FakePage>): Transport {
  return async (url) => {
    const page = pages[url];
    if (!page || page.fail) throw new Error(`transport failure: ${url}`);
    const result: TransportResponse = {
      status: page.status ?? 200,
      headers: { "content-type": page.contentType ?? "text/html; charset=utf-8" },
      body: Buffer.from(page.body, "utf8"),
      truncated: false,
      ttfbMs: 1,
    };
    return result;
  };
}

const scope: CrawlScopeSpec = { kind: "domain", startUrl: "https://site.test/" };

describe("crawlSite", () => {
  it("обходит ссылки в пределах хоста и дедуплицирует", async () => {
    const pages = {
      "https://site.test/": html(
        '<a href="/a">A</a><a href="/b#anchor">B</a><a href="https://other.test/">O</a><a href="/a">A2</a>',
      ),
      "https://site.test/a": html('<a href="/">home</a><a href="/c">C</a>'),
      "https://site.test/b": html("<p>no links</p>"),
      "https://site.test/c": html("<p>c</p>"),
      "https://site.test/robots.txt": { body: "", contentType: "text/plain" },
    };

    const onPage = vi.fn();
    const summary = await crawlSite(scope, {
      limit: 10,
      transport: buildTransport(pages),
      resolveHost: async () => ["93.184.216.34"],
      onPage,
    });

    expect(summary.pages.map((page) => page.url)).toEqual([
      "https://site.test/",
      "https://site.test/a",
      "https://site.test/b",
      "https://site.test/c",
    ]);
    expect(summary.errors).toEqual([]);
    expect(summary.blockedByRobots).toEqual([]);
    expect(summary.limitReached).toBe(false);
    expect(onPage).toHaveBeenCalledTimes(4);
  });

  it("соблюдает maxDepth", async () => {
    const pages = {
      "https://site.test/": html('<a href="/a">A</a>'),
      "https://site.test/a": html('<a href="/b">B</a>'),
      "https://site.test/b": html('<a href="/c">C</a>'),
      "https://site.test/c": html("deep"),
      "https://site.test/robots.txt": { body: "", contentType: "text/plain" },
    };

    const summary = await crawlSite(scope, {
      limit: 10,
      maxDepth: 1,
      transport: buildTransport(pages),
      resolveHost: async () => ["93.184.216.34"],
    });

    expect(summary.pages.map((page) => page.url)).toEqual([
      "https://site.test/",
      "https://site.test/a",
    ]);
  });

  it("пропускает запрещённое robots.txt и не ходит в него дважды", async () => {
    const pages = {
      "https://site.test/": html('<a href="/private">P</a><a href="/open">O</a>'),
      "https://site.test/private": html("secret"),
      "https://site.test/open": html("open"),
      "https://site.test/robots.txt": {
        body: "User-agent: *\nDisallow: /private\n",
        contentType: "text/plain",
      },
    };
    const transport = buildTransport(pages);
    const calls: string[] = [];
    const tracked: Transport = async (url, options) => {
      calls.push(url);
      return transport(url, options);
    };

    const summary = await crawlSite(scope, {
      limit: 10,
      transport: tracked,
      resolveHost: async () => ["93.184.216.34"],
    });

    expect(summary.pages.map((page) => page.url)).toEqual(["https://site.test/", "https://site.test/open"]);
    expect(summary.blockedByRobots).toEqual(["https://site.test/private"]);
    expect(calls.filter((url) => url.endsWith("/robots.txt"))).toHaveLength(1);
  });

  it("останавливается на лимите и сообщает limitReached", async () => {
    const pages: Record<string, FakePage> = {
      "https://site.test/": html(
        '<a href="/1">1</a><a href="/2">2</a><a href="/3">3</a>',
      ),
      "https://site.test/robots.txt": { body: "", contentType: "text/plain" },
    };
    for (const id of ["1", "2", "3"]) {
      pages[`https://site.test/${id}`] = html(`<p>${id}</p>`);
    }

    const summary = await crawlSite(scope, {
      limit: 2,
      transport: buildTransport(pages),
      resolveHost: async () => ["93.184.216.34"],
    });

    expect(summary.pages).toHaveLength(2);
    expect(summary.limitReached).toBe(true);
  });

  it("собирает ошибки страниц и продолжает обход", async () => {
    const pages = {
      "https://site.test/": html('<a href="/broken">B</a><a href="/ok">O</a>'),
      "https://site.test/broken": { body: "", fail: true },
      "https://site.test/ok": html("ok"),
      "https://site.test/robots.txt": { body: "", contentType: "text/plain" },
    };
    const onError = vi.fn();

    const summary = await crawlSite(scope, {
      limit: 10,
      transport: buildTransport(pages),
      resolveHost: async () => ["93.184.216.34"],
      onError,
    });

    expect(summary.pages.map((page) => page.url)).toEqual(["https://site.test/", "https://site.test/ok"]);
    expect(summary.errors).toEqual([
      {
        url: "https://site.test/broken",
        message: "network for https://site.test/broken: transport failure: https://site.test/broken",
      },
    ]);
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it("не извлекает ссылки из не-HTML", async () => {
    const pages = {
      "https://site.test/": html('<a href="/doc.pdf">pdf</a>'),
      "https://site.test/doc.pdf": { body: "%PDF-1.4", contentType: "application/pdf" },
      "https://site.test/robots.txt": { body: "", contentType: "text/plain" },
    };
    const summary = await crawlSite(scope, {
      limit: 10,
      transport: buildTransport(pages),
      resolveHost: async () => ["93.184.216.34"],
    });
    expect(summary.pages).toHaveLength(2);
  });

  it("наружу за пределы хоста не выходит", async () => {
    const pages = {
      "https://site.test/": html('<a href="https://other.test/x">out</a>'),
      "https://site.test/robots.txt": { body: "", contentType: "text/plain" },
    };
    const calls: string[] = [];
    const transport = buildTransport(pages);
    const summary = await crawlSite(scope, {
      limit: 10,
      transport: async (url, options) => {
        calls.push(url);
        return transport(url, options);
      },
      resolveHost: async () => ["93.184.216.34"],
    });
    expect(summary.pages).toHaveLength(1);
    expect(calls.some((url) => url.includes("other.test"))).toBe(false);
  });

  it("прекращает обход при отмене", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      crawlSite(scope, {
        limit: 10,
        transport: buildTransport({}),
        resolveHost: async () => ["93.184.216.34"],
        signal: controller.signal,
      }),
    ).rejects.toBeInstanceOf(CrawlAbortedError);
  });

  it("проверяет положительный limit", async () => {
    await expect(
      crawlSite(scope, { limit: 0, transport: buildTransport({}) }),
    ).rejects.toThrow(/positive integer/);
  });
});
