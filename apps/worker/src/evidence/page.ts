import type { FetchResult } from "@seo/crawler";
import { redactHeaders, redactUrl } from "@seo/shared";
import type { EvidenceObjectRecord } from "@seo/db";
import { type CasObject, type EvidenceCas, createEvidenceCas } from "./cas";

/**
 * Evidence страницы (§7.2): html + заголовки (REDACTED) + цепочка редиректов +
 * final_url + флаг rendered. Один объект на страницу — тогда одна ссылка на
 * страницу и одна на findings, а refcount в БД остаётся честным счётчиком.
 */

/** Предел HTML в evidence: дальше страница считалась бы гигантской, а не интересной. */
export const MAX_EVIDENCE_HTML_CHARS = 5_000_000;

export interface PageEvidenceBundle {
  url: string;
  finalUrl: string;
  status: number;
  /** Рендер JS не выполняется в service-lane — false фиксируется в evidence. */
  rendered: boolean;
  charset: string;
  contentType: string | null;
  bytes: number;
  truncated: boolean;
  ttfbMs: number;
  /** Цепочка редиректов после redaction. */
  redirects: string[];
  /** Заголовки ответа после redaction (Cookie/Set-Cookie/Authorization и т.п.). */
  headers: Record<string, string>;
  html: string;
  htmlTruncated: boolean;
}

export function buildPageEvidence(page: FetchResult): PageEvidenceBundle {
  const html = page.body.length > MAX_EVIDENCE_HTML_CHARS
    ? page.body.slice(0, MAX_EVIDENCE_HTML_CHARS)
    : page.body;
  return {
    url: redactUrl(page.url),
    finalUrl: redactUrl(page.finalUrl),
    status: page.status,
    rendered: false,
    charset: page.charset,
    contentType: page.contentType,
    bytes: page.bytes,
    truncated: page.truncated,
    ttfbMs: page.ttfbMs,
    redirects: page.redirects.map((hop) => redactUrl(hop)),
    headers: redactHeaders(page.headers),
    html,
    htmlTruncated: html.length !== page.body.length,
  };
}

/** Порт записи evidence в БД (реализуется DomainStore). */
export interface EvidenceRecorder {
  recordEvidence(record: EvidenceObjectRecord): Promise<{ sha256: string; refcount: number; reused: boolean }>;
}

export interface PageEvidenceSink {
  readonly kind: string;
  /** Пишет файл в CAS и строку в БД; null — evidence не записан (ошибка залогирована вызывающим). */
  record(page: FetchResult): Promise<CasObject | null>;
}

export const PAGE_EVIDENCE_KIND = "page";

export const DEFAULT_EVIDENCE_RETENTION_DAYS = 90;

export function retentionExpiry(
  retentionDays: number = DEFAULT_EVIDENCE_RETENTION_DAYS,
  now: Date = new Date(),
): Date {
  return new Date(now.getTime() + retentionDays * 24 * 60 * 60 * 1000);
}

export interface PageEvidenceSinkOptions {
  cas: EvidenceCas;
  recorder: EvidenceRecorder;
  retentionDays?: number;
  now?: () => Date;
}

export function createPageEvidenceSink(options: PageEvidenceSinkOptions): PageEvidenceSink {
  const { cas, recorder } = options;
  const retentionDays = options.retentionDays ?? DEFAULT_EVIDENCE_RETENTION_DAYS;
  const now = options.now ?? (() => new Date());

  return {
    kind: PAGE_EVIDENCE_KIND,

    async record(page) {
      const bundle = buildPageEvidence(page);
      const object = cas.put(JSON.stringify(bundle), { ext: "json", gzip: true });
      await recorder.recordEvidence({
        sha256: object.sha256,
        kind: PAGE_EVIDENCE_KIND,
        size: object.size,
        path: object.path,
        redacted: true,
        expiresAt: retentionExpiry(retentionDays, now()),
      });
      return object;
    },
  };
}

export interface PageEvidenceSinkConfig {
  evidenceDir: string;
  recorder: EvidenceRecorder;
  retentionDays?: number;
  now?: () => Date;
}

export function createPageEvidenceSinkFromDir(config: PageEvidenceSinkConfig): PageEvidenceSink {
  return createPageEvidenceSink({
    cas: createEvidenceCas(config.evidenceDir),
    recorder: config.recorder,
    ...(config.retentionDays === undefined ? {} : { retentionDays: config.retentionDays }),
    ...(config.now === undefined ? {} : { now: config.now }),
  });
}
