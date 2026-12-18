import { describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FetchResult } from "@seo/crawler";
import type { EvidenceObjectRecord } from "@seo/db";
import { createEvidenceCas } from "./cas";
import {
  DEFAULT_EVIDENCE_RETENTION_DAYS,
  MAX_EVIDENCE_HTML_CHARS,
  buildPageEvidence,
  createPageEvidenceSink,
  createPageEvidenceSinkFromDir,
} from "./page";

function page(overrides: Partial<FetchResult> = {}): FetchResult {
  return {
    url: "https://site.test/page",
    finalUrl: "https://site.test/page",
    status: 200,
    ok: true,
    depth: 1,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "set-cookie": "session=abc",
      authorization: "Bearer token",
      etag: '"abc"',
    },
    contentType: "text/html",
    charset: "utf-8",
    body: "<html><body>page</body></html>",
    bytes: 30,
    truncated: false,
    ttfbMs: 42,
    redirects: ["https://site.test/old?token=secret"],
    ...overrides,
  };
}

describe("buildPageEvidence", () => {
  it("вычищает Cookie/Authorization из заголовков и токены из URL", () => {
    const bundle = buildPageEvidence(page());

    expect(bundle.headers["set-cookie"]).toBe("[redacted]");
    expect(bundle.headers.authorization).toBe("[redacted]");
    expect(bundle.headers.etag).toBe('"abc"');
    expect(bundle.redirects[0]).toContain("token=%5Bredacted%5D");
    expect(bundle.redirects[0]).not.toContain("secret");
    expect(bundle.rendered).toBe(false);
    expect(bundle.html).toContain("page");
  });

  it("обрезает слишком большой HTML и фиксирует это флагом", () => {
    const big = "x".repeat(MAX_EVIDENCE_HTML_CHARS + 10);
    const bundle = buildPageEvidence(page({ body: big }));

    expect(bundle.html).toHaveLength(MAX_EVIDENCE_HTML_CHARS);
    expect(bundle.htmlTruncated).toBe(true);
    expect(bundle.bytes).toBe(30);
  });
});

describe("createPageEvidenceSink", () => {
  it("пишет файл в CAS и регистрирует объект со сроком хранения", async () => {
    const root = mkdtempSync(join(tmpdir(), "seo-evidence-page-"));
    const recorded: EvidenceObjectRecord[] = [];
    const sink = createPageEvidenceSink({
      cas: createEvidenceCas(root),
      recorder: {
        recordEvidence: async (record) => {
          recorded.push(record);
          return { sha256: record.sha256, refcount: 1, reused: false };
        },
      },
      now: () => new Date("2026-11-19T00:00:00.000Z"),
    });

    const object = await sink.record(page());

    expect(object).not.toBeNull();
    expect(recorded).toHaveLength(1);
    const entry = recorded[0]!;
    expect(entry.sha256).toBe(object!.sha256);
    expect(entry.kind).toBe("page");
    expect(entry.path).toBe(object!.path);
    expect(entry.redacted).toBe(true);
    expect(entry.size).toBe(object!.size);
    const days =
      (entry.expiresAt!.getTime() - new Date("2026-11-19T00:00:00.000Z").getTime()) /
      (24 * 60 * 60 * 1000);
    expect(days).toBe(DEFAULT_EVIDENCE_RETENTION_DAYS);
  });

  it("createPageEvidenceSinkFromDir поднимает CAS по EVIDENCE_DIR", async () => {
    const root = mkdtempSync(join(tmpdir(), "seo-evidence-dir-"));
    const sink = createPageEvidenceSinkFromDir({
      evidenceDir: root,
      recorder: {
        recordEvidence: async () => ({ sha256: "x", refcount: 1, reused: false }),
      },
    });
    const object = await sink.record(page());
    expect(object?.path).toContain("/");
    expect(sink.kind).toBe("page");
  });
});
