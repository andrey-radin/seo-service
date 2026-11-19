import { randomUUID } from "node:crypto";
import { parseEnv } from "@seo/shared";
import type {
  ClaimedJob,
  CrawlLinkRecord,
  CrawlPageRecord,
  CrawlPageRow,
  FindingRecord,
  FindingRow,
  ReportRecord,
  ScoreRecord,
  ScoreRow,
} from "@seo/db";
import type { Transport, TransportResponse } from "@seo/crawler";
import { silentLogger } from "../logger";
import type { WorkerQueue } from "../ports";
import type { JobContext } from "./types";
import type { DomainStore } from "./store";

/** Тестовая инфраструктура обработчиков: стор в памяти + фейковый транспорт. */

export interface MemoryStoreState {
  pages: Map<string, CrawlPageRow>;
  links: CrawlLinkRecord[];
  findings: FindingRow[];
  scores: ScoreRow[];
  reports: Array<ReportRecord & { runId: string }>;
  manifests: Map<string, Record<string, unknown>>;
  clearedRuns: string[];
  /** Справочники §5.2, которые «есть в БД» (kind → entries). */
  dictionaries: Map<string, unknown>;
  /** Сохранённые наборы фраз (F-T1-06): projectId, имя, фразы. */
  keywordSets: Array<{
    projectId: string;
    name: string;
    source: string;
    phrases: string[];
    lemmaKeys: Array<string | null>;
  }>;
}

export interface MemoryStore {
  store: DomainStore;
  state: MemoryStoreState;
}

export function createMemoryStore(
  overrides: Partial<Pick<MemoryStoreState, "findings" | "scores" | "dictionaries">> = {},
): MemoryStore {
  const state: MemoryStoreState = {
    pages: new Map(),
    links: [],
    findings: overrides.findings ?? [],
    scores: overrides.scores ?? [],
    reports: [],
    manifests: new Map(),
    clearedRuns: [],
    dictionaries: overrides.dictionaries ?? new Map(),
    keywordSets: [],
  };

  const store: DomainStore = {
    async clearCrawlResults(runId) {
      state.clearedRuns.push(runId);
      state.pages.clear();
      state.links = [];
      state.findings = [];
      state.scores = [];
    },
    async getActiveScoringConfig() {
      return {
        version: "1.0.0",
        thresholds: { titleMinPx: 200, titleMaxPx: 580 },
        penalties: {
          severityWeights: { critical: 30, warning: 10, info: 2 },
          targetCoverageDefault: 0.1,
        },
      };
    },
    async insertCrawlPage(_runId, page: CrawlPageRecord) {
      const id = randomUUID();
      state.pages.set(id, {
        id,
        url: page.url,
        finalUrl: page.finalUrl ?? null,
        status: page.status ?? null,
        depth: page.depth ?? 0,
        rendered: page.rendered ?? false,
        meta: page.meta ?? {},
      });
      return id;
    },
    async insertCrawlLinks(_runId, links: readonly CrawlLinkRecord[]) {
      state.links.push(...links);
      return links.length;
    },
    async replaceFindings(_runId, _ruleIds, entries: readonly FindingRecord[]) {
      state.findings = entries.map((entry) => ({
        id: randomUUID(),
        ruleId: entry.ruleId,
        severity: entry.severity,
        url: entry.url ?? null,
        data: entry.data ?? {},
      }));
      return entries.length;
    },
    async replaceScore(_runId, score: ScoreRecord) {
      const id = randomUUID();
      state.scores = [
        {
          kind: score.kind,
          scope: score.scope,
          url: score.url ?? null,
          value: score.value,
          breakdown: score.breakdown ?? {},
          scoringVersion: score.scoringVersion,
        },
      ];
      return id;
    },
    async listCrawlPages(_runId, limit) {
      const rows = [...state.pages.values()];
      return typeof limit === "number" ? rows.slice(0, limit) : rows;
    },
    async listFindings() {
      return state.findings;
    },
    async getScore(_runId, kind = "seo") {
      return state.scores.find((score) => score.kind === kind) ?? null;
    },
    async replaceReport(runId, report: ReportRecord) {
      const id = randomUUID();
      state.reports = state.reports.filter(
        (entry) => !(entry.runId === runId && entry.template === report.template),
      );
      state.reports.push({ ...report, runId });
      return id;
    },
    async updateRunManifest(runId, patch) {
      state.manifests.set(runId, { ...(state.manifests.get(runId) ?? {}), ...patch });
    },
    async getDictionary(kind) {
      const entries = state.dictionaries.get(kind);
      if (entries === undefined) return null;
      return { kind, version: "1.0.0", entries };
    },
    async saveKeywordSet(input) {
      const seen = new Set<string>();
      const phrases: string[] = [];
      const lemmaKeys: Array<string | null> = [];
      input.keywords.forEach((entry) => {
        const key = entry.phrase.trim().toLowerCase();
        if (seen.has(key)) return;
        seen.add(key);
        phrases.push(entry.phrase);
        lemmaKeys.push(entry.lemmaKey ?? null);
      });
      state.keywordSets.push({
        projectId: input.projectId,
        name: input.name,
        source: input.source ?? "manual",
        phrases,
        lemmaKeys,
      });
      return { setId: randomUUID(), inserted: phrases.length };
    },
  };

  return { store, state };
}

export function seedPage(
  state: MemoryStoreState,
  page: Partial<CrawlPageRow> & { url: string },
): void {
  const id = page.id ?? randomUUID();
  state.pages.set(id, {
    id,
    url: page.url,
    finalUrl: page.finalUrl ?? page.url,
    status: page.status ?? 200,
    depth: page.depth ?? 0,
    rendered: page.rendered ?? false,
    meta: page.meta ?? {},
  });
}

export interface TestJobOptions {
  kind?: ClaimedJob["kind"];
  payload?: Record<string, unknown>;
  lane?: ClaimedJob["lane"];
  runStatus?: string;
  manifest?: Record<string, unknown>;
  reportsDir?: string;
}

export function createTestContext(options: TestJobOptions = {}): {
  ctx: JobContext;
  job: ClaimedJob;
  controller: AbortController;
} {
  const job: ClaimedJob = {
    id: randomUUID(),
    runId: randomUUID(),
    kind: options.kind ?? "crawl",
    payload: options.payload ?? {},
    lane: options.lane ?? "service",
    method: null,
    unitIndex: 0,
    attempts: 1,
    maxAttempts: 3,
    costEstimate: 1,
  };
  const controller = new AbortController();
  const queue = {
    getRun: async (runId: string) =>
      runId === job.runId
        ? {
            runId,
            projectId: null,
            kind: "tool" as const,
            toolId: "quick_audit",
            status: (options.runStatus ?? "running") as never,
            manifest: options.manifest ?? {},
            initiatedBy: randomUUID(),
            creditDate: "2026-11-19",
          }
        : null,
  } as unknown as WorkerQueue;

  const ctx: JobContext = {
    job,
    signal: controller.signal,
    log: silentLogger,
    queue,
    env: parseEnv({
      DATABASE_URL: "postgres://test",
      REPORTS_DIR: options.reportsDir ?? "C:/Temp/opencode/handler-reports",
    }),
  };
  return { ctx, job, controller };
}

export function htmlResponse(
  body: string,
  init: { status?: number; headers?: Record<string, string> } = {},
): TransportResponse {
  return {
    status: init.status ?? 200,
    headers: { "content-type": "text/html; charset=utf-8", ...init.headers },
    body: Buffer.from(body, "utf8"),
    truncated: false,
    ttfbMs: 3,
  };
}

export function mapTransport(pages: Record<string, TransportResponse | string>): Transport {
  return async (url) => {
    const found = pages[url];
    if (found === undefined) {
      return htmlResponse("not found", {
        status: 404,
        headers: { "content-type": "text/plain" },
      });
    }
    return typeof found === "string" ? htmlResponse(found) : found;
  };
}

export const resolvePublic = async (): Promise<readonly string[]> => ["93.184.216.34"];

export function fullPage(title: string, extra = ""): string {
  return (
    `<html lang="ru"><head><title>${title}</title>` +
    `<meta name="description" content="${"Д".repeat(120)}">` +
    `<link rel="canonical" href="https://site.test/"></head>` +
    `<body><h1>${title}</h1><p>${"текст ".repeat(200)}</p>${extra}</body></html>`
  );
}
