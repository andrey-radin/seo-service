import { randomUUID } from "node:crypto";
import { parseEnv } from "@seo/shared";
import type {
  AiCheckRecord,
  AiCheckRow,
  BrowserSessionRow,
  ClaimedJob,
  CompetitorCandidateRecord,
  CrawlLinkRecord,
  CrawlPageRecord,
  CrawlPageRow,
  CrawlGraphRow,
  EvidenceObjectRecord,
  DomainFactRecord,
  DomainFactRow,
  DomainMirrorsRecord,
  FilterCheckRecord,
  FilterCheckRow,
  FindingRecord,
  FindingRow,
  IndexCheckRecord,
  KeywordRow,
  KeywordTargetRow,
  ListAiChecksQuery,
  ListFilterChecksQuery,
  NeuroMetricDailyRow,
  NeuroPromptRecord,
  NeuroPromptRow,
  NeuroPromptSetRecord,
  NeuroPromptSetRow,
  PositionSnapshotRow,
  ProjectSnapshotRow,
  QueryMetricRecord,
  ReplaceClustersInput,
  ReplaceClustersResult,
  ReportEvidenceRefRecord,
  ReportRecord,
  ResolvedSession,
  SaveCompetitorSnapshotInput,
  SaveDiscoveryPositionsInput,
  ScoreRecord,
  ScoreRow,
  SerpCacheLookup,
  SerpCacheRecord,
  SerpCacheRow,
  SubdomainRecord,
  SaveSerpPositionsInput,
  SaveSerpPositionsResult,
  SerpPositionInput,
  TrackedKeywordRow,
  TodoTaskRow,
  TodoTaskUpsertRecord,
  TrafficDailyRow,
  WebmasterDailyRow,
  WordstatFrequencyRow,
} from "@seo/db";
import type { Engine } from "@seo/shared";
import type { Transport, TransportResponse } from "@seo/crawler";
import { silentLogger } from "../logger";
import type { WorkerQueue } from "../ports";
import type { JobContext } from "./types";
import type { DomainStore } from "./store";

/** Тестовая инфраструктура обработчиков: стор в памяти + фейковый транспорт. */

export interface MemoryStoreState {
  /** runId=null — legacy unscoped fixture из seedPage; insertCrawlPage всегда scoped. */
  pages: Map<string, CrawlPageRow & { runId: string | null }>;
  links: CrawlLinkRecord[];
  findings: FindingRow[];
  /** Запуск, которому принадлежат `findings` (null — не привязаны). */
  findingsRunId: string | null;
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
  /** §7.2: CAS-объекты evidence (sha256 → метаданные и refcount). */
  evidence: Map<
    string,
    {
      sha256: string;
      kind: string;
      size: number;
      path: string;
      refcount: number;
      expiresAt: Date | null;
    }
  >;
  /** §5.8: связи отчёт → evidence. */
  reportEvidenceRefs: Array<{ reportId: string; sha256: string; section: string }>;
  /** §11.7: кэш выдачи. */
  serpCache: Array<SerpCacheRow & { projectId: string | null }>;
  /** §11.6: точечные позиции SERP. */
  serpPositions: Array<SerpPositionInput & { projectId: string; setId: string }>;
  /** Атомарно дописанные элементы manifest.<key>. */
  manifestItems: Map<string, Map<string, unknown[]>>;
  /** F-T3-02: projectId → (docRef → запись с вектором). */
  embeddings: Map<string, Map<string, { model: string; kind?: string; embedding: number[] }>>;
  /** F-T1-01/02: загруженные файлы импорта. */
  importFiles: Map<string, { id: string; projectId: string; kind: string; originalName: string; path: string | null }>;
  topvisorPositions: Array<{ projectId: string; rows: unknown[] }>;
  urlGroups: Array<{ projectId: string; name: string; urls: string[] }>;
  projectEvents: Array<{
    id: string;
    projectId: string;
    date: string;
    title: string;
    kind: string;
    description?: string | null;
    urlGroupId?: string | null;
  }>;
  /** Домены проектов (для tracked_keywords). */
  projectDomains: Map<string, string>;
  /** GAP-04: регион проекта (wordstat-регион привязки + регионы настроек). */
  projectRegions: Map<string, { wordstatRegion: string | null; settingsRegions: string[] }>;
  /** §F-T2-04: позиции конкурентов из discovery. */
  competitorPositions: Array<{ projectId: string; setId: string } & Record<string, unknown>>;
  /** §F-T2-04: кандидаты в конкуренты. */
  competitorCandidates: Array<Record<string, unknown>>;
  /** §F-T2-04: подтверждённые конкуренты. */
  projectCompetitors: Map<string, Array<{ domain: string; name: string | null; siteType: string | null }>>;
  /** §F-T2-04: снимки видимости. */
  competitorSnapshots: Array<Record<string, unknown>>;
  /** F-T2-05: проверки индексации. */
  indexChecks: Array<Record<string, unknown>>;
  /** F-T2-06: факты по доменам (ключ — registrable domain). */
  domainFacts: Map<string, DomainFactRecord>;
  /** F-T2-06: зеркала домена. */
  domainMirrors: Map<string, DomainMirrorsRecord>;
  /** F-T2-15: поддомены (ключ — domain|subdomain). */
  subdomains: Map<string, SubdomainRecord>;
  /** F-T2-17: дневной трафик (Метрика/GSC). */
  trafficDaily: Array<TrafficDailyRow & { projectId: string }>;
  projectSnapshots: ProjectSnapshotRow[];
  /** F-T2-17: дневные показы Вебмастера. */
  webmasterDaily: Array<WebmasterDailyRow & { projectId: string }>;
  /** F-T2-17: панель признаков (append-only). */
  filterChecks: Array<FilterCheckRow>;
  /** F-T2-07: срезы позиций. */
  positionSnapshots: PositionSnapshotRow[];
  /** Спека weekly-digest: отправленные уведомления (заглушка emitNotification). */
  emittedNotifications: unknown[];
  /** F-T2-07: назначенные целевые URL. */
  keywordTargets: KeywordTargetRow[];
  /** F-T2-07: граф последнего краула. */
  crawlGraph: CrawlGraphRow | null;
  /** F-T2-07: TO DO (ключ — projectId|taskKey). */
  todoTasks: Map<
    string,
    TodoTaskUpsertRecord & {
      projectId: string;
      status: string;
      firstSeenRun: string;
      lastSeenRun: string;
    }
  >;
  /** F-T2-08: фразы наборов (вход кластеризации). */
  keywordRows: Array<KeywordRow & { projectId: string }>;
  /** F-T2-08: частоты Wordstat из кэша. */
  wordstatFrequencies: WordstatFrequencyRow[];
  /** F-T2-08: записанные кластеры. */
  clusters: Array<{
    id: string;
    projectId: string;
    setId: string | null;
    method: string;
    threshold: number | null;
    region: string | null;
    engine: string | null;
    status: string;
  }>;
  /** F-T2-08: элементы кластеров. */
  clusterItems: Array<{ clusterId: string; keywordId: string; status: string }>;
  /** F-T2-09: query_metrics (ключ keywordId|region). */
  queryMetrics: QueryMetricRecord[];
  /** F-T2-18: наборы промптов нейро-проверок. */
  neuroPromptSets: NeuroPromptSetRow[];
  /** F-T2-18: промпты наборов. */
  neuroPrompts: NeuroPromptRow[];
  /** F-T2-18: append-only база проверок. */
  aiChecks: Array<AiCheckRecord & { id: string; checkedAt: Date }>;
  /** F-T2-18: браузерные сессии (§13.2), включая нейро. */
  browserSessions: BrowserSessionRow[];
  /** F-T2-19: дневные агрегаты нейро-метрик (§13.6). */
  neuroMetrics: NeuroMetricDailyRow[];
  neuroEngineHealth: Array<{
    engine: string;
    status: "ok" | "drifted" | "paused";
    reason: string | null;
    driftPercent: number | null;
    lastCanaryAt: Date;
    updatedAt: Date;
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
    findingsRunId: null,
    scores: overrides.scores ?? [],
    reports: [],
    manifests: new Map(),
    clearedRuns: [],
    dictionaries: overrides.dictionaries ?? new Map(),
    keywordSets: [],
    evidence: new Map(),
    reportEvidenceRefs: [],
    serpCache: [],
    serpPositions: [],
    manifestItems: new Map(),
    embeddings: new Map(),
    importFiles: new Map(),
    topvisorPositions: [],
    urlGroups: [],
    projectEvents: [],
    projectDomains: new Map(),
    projectRegions: new Map(),
    competitorPositions: [],
    competitorCandidates: [],
    projectCompetitors: new Map(),
    competitorSnapshots: [],
    indexChecks: [],
    domainFacts: new Map(),
    domainMirrors: new Map(),
    subdomains: new Map(),
    trafficDaily: [],
    projectSnapshots: [],
    webmasterDaily: [],
    filterChecks: [],
    positionSnapshots: [],
    emittedNotifications: [],
    keywordTargets: [],
    crawlGraph: null,
    todoTasks: new Map(),
    keywordRows: [],
    wordstatFrequencies: [],
    clusters: [],
    clusterItems: [],
    queryMetrics: [],
    neuroPromptSets: [],
    neuroPrompts: [],
    aiChecks: [],
    browserSessions: [],
    neuroMetrics: [],
    neuroEngineHealth: [],
  };

  /** Общий селектор проверок для listAiChecks/countAiChecks (F-T2-19). */
  function readChecks(query: ListAiChecksQuery): AiCheckRow[] {
    const sets = new Map(state.neuroPromptSets.map((set) => [set.id, set]));
    const prompts = new Map(state.neuroPrompts.map((prompt) => [prompt.id, prompt]));
    return state.aiChecks
      .filter((record) => {
        const prompt = prompts.get(record.promptId);
        const set = prompt === undefined ? undefined : sets.get(prompt.setId);
        return set?.projectId === query.projectId;
      })
      .filter((record) => {
        const prompt = prompts.get(record.promptId);
        if (query.setId !== undefined && prompt?.setId !== query.setId) return false;
        if (query.engines && query.engines.length > 0 && !query.engines.includes(record.engine)) {
          return false;
        }
        if (
          query.statuses &&
          query.statuses.length > 0 &&
          !query.statuses.includes(record.status)
        ) {
          return false;
        }
        if (query.since !== undefined && record.checkedAt < query.since) return false;
        if (query.until !== undefined && record.checkedAt > query.until) return false;
        return true;
      })
      .sort((left, right) => right.checkedAt.getTime() - left.checkedAt.getTime())
      .slice(0, query.limit ?? 500)
      .map((record) => ({
        id: record.id,
        promptId: record.promptId,
        promptText: prompts.get(record.promptId)?.text ?? "",
        intentName: prompts.get(record.promptId)?.intentName ?? null,
        runId: record.runId ?? null,
        repeat: record.repeat ?? null,
        engine: record.engine,
        region: record.region,
        checkedAt: record.checkedAt,
        answerRef: record.answerRef,
        screenshotRef: record.screenshotRef,
        answerText: record.answerText,
        sources: [...record.sources],
        brandMentions: record.brandMentions,
        competitorMentions: record.competitorMentions,
        siteCited: record.siteCited,
        siteSourcePosition: record.siteSourcePosition,
        citationQuality: record.citationQuality ?? "unknown",
        sentiment: record.sentiment ?? null,
        sentimentScore: record.sentimentScore ?? null,
        sentimentAspects: record.sentimentAspects ?? {},
        status: record.status,
        sessionId: record.sessionId ?? null,
      }));
  }

  const store: DomainStore = {
    saveWordstatFrequencies: async () => 0,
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
    async insertCrawlPage(runId, page: CrawlPageRecord) {
      const id = randomUUID();
      state.pages.set(id, {
        id,
        runId,
        url: page.url,
        finalUrl: page.finalUrl ?? null,
        status: page.status ?? null,
        depth: page.depth ?? 0,
        rendered: page.rendered ?? false,
        evidenceRef: page.evidenceRef ?? null,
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
        evidenceRefs: entry.evidenceRefs ?? [],
        data: entry.data ?? {},
      }));
      return entries.length;
    },
    async replaceScore(_runId, score: ScoreRecord) {
      const id = randomUUID();
      // Как в БД: удаляем только тот же kind, остальные скоры прогона живут.
      state.scores = state.scores.filter((entry) => entry.kind !== score.kind);
      state.scores.push({
        kind: score.kind,
        scope: score.scope,
        url: score.url ?? null,
        value: score.value,
        breakdown: score.breakdown ?? {},
        scoringVersion: score.scoringVersion,
      });
      return id;
    },
    async replacePageScores(_runId, kind, records: readonly ScoreRecord[]) {
      state.scores = state.scores.filter(
        (score) => !(score.kind === kind && score.scope === "page"),
      );
      state.scores.push(
        ...records.map((score) => ({
          kind: score.kind,
          scope: score.scope,
          url: score.url ?? null,
          value: score.value,
          breakdown: score.breakdown ?? {},
          scoringVersion: score.scoringVersion,
        })),
      );
      return records.length;
    },
    async listCrawlPages(runId, limit) {
      const rows = [...state.pages.values()].filter((row) => row.runId === null || row.runId === runId);
      return typeof limit === "number" ? rows.slice(0, limit) : rows;
    },
    async latestCrawlRunId(_projectId) {
      // В памяти нет связки run→project: возвращаем runId последней вставленной страницы.
      let latest: string | null = null;
      for (const row of state.pages.values()) {
        if (row.runId !== null) latest = row.runId;
      }
      return latest;
    },
    async listFindings(runId) {
      if (state.findingsRunId !== null && runId !== state.findingsRunId) return [];
      return state.findings;
    },
    async getLatestRunWithFindings() {
      if (state.findings.length === 0) return null;
      return { runId: state.findingsRunId ?? state.crawlGraph?.runId ?? "findings-run" };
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
    async recordEvidence(record: EvidenceObjectRecord) {
      const existing = state.evidence.get(record.sha256);
      if (existing) {
        existing.refcount += 1;
        return { sha256: record.sha256, refcount: existing.refcount, reused: true };
      }
      state.evidence.set(record.sha256, {
        sha256: record.sha256,
        kind: record.kind,
        size: record.size,
        path: record.path,
        refcount: 1,
        expiresAt: record.expiresAt ?? null,
      });
      return { sha256: record.sha256, refcount: 1, reused: false };
    },
    async releaseEvidence(shas: readonly string[]) {
      let released = 0;
      for (const sha of new Set(shas)) {
        const entry = state.evidence.get(sha);
        if (!entry) continue;
        entry.refcount = Math.max(0, entry.refcount - 1);
        released += 1;
      }
      return released;
    },
    async insertReportEvidenceRefs(reportId: string, refs: readonly ReportEvidenceRefRecord[]) {
      let inserted = 0;
      for (const ref of refs) {
        const exists = state.reportEvidenceRefs.some(
          (entry) =>
            entry.reportId === reportId &&
            entry.sha256 === ref.sha256 &&
            entry.section === ref.section,
        );
        if (exists) continue;
        state.reportEvidenceRefs.push({ reportId, sha256: ref.sha256, section: ref.section });
        inserted += 1;
      }
      return inserted;
    },
    async deleteEvidence(shas: readonly string[]) {
      let deleted = 0;
      for (const sha of new Set(shas)) {
        if (state.evidence.delete(sha)) deleted += 1;
      }
      return deleted;
    },
    async listExpiredEvidence(now: Date, limit = 500) {
      return [...state.evidence.values()]
        .filter(
          (entry) =>
            entry.expiresAt !== null &&
            entry.expiresAt.getTime() <= now.getTime() &&
            entry.refcount <= 0,
        )
        .slice(0, limit)
        .map((entry) => ({
          sha256: entry.sha256,
          kind: entry.kind,
          size: entry.size,
          path: entry.path,
          refcount: entry.refcount,
          expiresAt: entry.expiresAt,
        }));
    },
    async getEvidenceUsage() {
      let bytes = 0;
      for (const entry of state.evidence.values()) bytes += entry.size;
      return { objects: state.evidence.size, bytes };
    },
    async findSerpCache(
      lookup: SerpCacheLookup,
      maxAgeMs: number,
      now: Date = new Date(),
      projectId?: string,
    ) {
      const cutoff = now.getTime() - maxAgeMs;
      const matches = state.serpCache
        .filter(
          (row) =>
            (projectId === undefined || row.projectId === projectId) &&
            row.engine === lookup.engine &&
            row.query === lookup.query &&
            row.region === lookup.region &&
            row.device === lookup.device &&
            row.method === lookup.method &&
            row.fetchedAt.getTime() >= cutoff,
        )
        .sort((left, right) => right.fetchedAt.getTime() - left.fetchedAt.getTime());
      return matches[0] ?? null;
    },
    async findWorkspaceSerpCache(
      _workspaceId: string,
      lookup: SerpCacheLookup,
      maxAgeMs: number,
      now: Date = new Date(),
      excludeProjectId?: string,
    ) {
      // В памяти workspace один: workspace-кэш = записи любого проекта,
      // кроме исключённого (патч v3.8.1 §6).
      const cutoff = now.getTime() - maxAgeMs;
      const matches = state.serpCache
        .filter(
          (row) =>
            (excludeProjectId === undefined || row.projectId !== excludeProjectId) &&
            row.engine === lookup.engine &&
            row.query === lookup.query &&
            row.region === lookup.region &&
            row.device === lookup.device &&
            row.method === lookup.method &&
            row.fetchedAt.getTime() >= cutoff,
        )
        .sort((left, right) => right.fetchedAt.getTime() - left.fetchedAt.getTime());
      const found = matches[0];
      return found ? { ...found, originProjectId: found.projectId } : null;
    },
    async getProjectWorkspaceId(_projectId: string) {
      // В памяти workspace один; вернём фиктивный id, если проект известен.
      return "workspace-test";
    },
    async saveSerpCache(record: SerpCacheRecord) {
      const id = randomUUID();
      state.serpCache.push({
        id,
        engine: record.engine,
        query: record.query,
        region: record.region,
        device: record.device,
        method: record.method,
        provider: record.provider,
        fetchedAt: record.fetchedAt,
        organicResults: [...record.organicResults],
        serpFeatures: record.serpFeatures,
        projectId: record.projectId ?? null,
      });
      return id;
    },
    async saveSerpPositions(input: SaveSerpPositionsInput): Promise<SaveSerpPositionsResult> {
      const setId = randomUUID();
      for (const record of input.records) {
        const index = state.serpPositions.findIndex(
          (row) =>
            row.projectId === input.projectId &&
            row.phrase === record.phrase &&
            row.date === record.date &&
            row.region === record.region &&
            row.device === record.device &&
            row.engine === record.engine,
        );
        const stored = { ...record, projectId: input.projectId, setId };
        if (index >= 0) state.serpPositions[index] = stored;
        else state.serpPositions.push(stored);
      }
      return {
        setId,
        saved: input.records.length,
        updated: 0,
        nonCanonical: 0,
      };
    },
    async listTrackedKeywords(projectId: string, limit = 1_000): Promise<TrackedKeywordRow[]> {
      const rows: TrackedKeywordRow[] = [];
      for (const set of state.keywordSets) {
        if (set.projectId !== projectId) continue;
        for (const phrase of set.phrases) {
          rows.push({
            keywordId: randomUUID(),
            phrase,
            region: null,
            engine: null,
            deviceDefault: null,
          });
          if (rows.length >= limit) return rows;
        }
      }
      return rows;
    },
    async getProjectDomain(projectId: string) {
      return state.projectDomains.get(projectId) ?? null;
    },
    async getProjectRegion(projectId: string) {
      return state.projectRegions.get(projectId) ?? null;
    },
    async saveDiscoveryPositions(input: SaveDiscoveryPositionsInput) {
      const setId = randomUUID();
      for (const record of input.records) {
        const index = state.competitorPositions.findIndex(
          (row) =>
            row.projectId === input.projectId &&
            row.phrase === record.phrase &&
            row.competitorDomain === record.competitorDomain &&
            row.date === record.date &&
            row.region === record.region &&
            row.device === record.device &&
            row.engine === record.engine,
        );
        const stored = { ...record, projectId: input.projectId, setId };
        if (index >= 0) state.competitorPositions[index] = stored;
        else state.competitorPositions.push(stored);
      }
      return { setId, saved: input.records.length };
    },
    async upsertCompetitorCandidates(records: readonly CompetitorCandidateRecord[]) {
      for (const record of records) {
        const index = state.competitorCandidates.findIndex(
          (row) => row.projectId === record.projectId && row.domain === record.domain,
        );
        const stored: Record<string, unknown> = { ...record, status: "candidate" };
        if (index >= 0) {
          // status намеренно сохраняется: no-auto-track.
          const previousStatus = state.competitorCandidates[index]?.status ?? "candidate";
          state.competitorCandidates[index] = { ...stored, status: previousStatus };
        } else {
          state.competitorCandidates.push(stored);
        }
      }
      return records.length;
    },
    async listProjectCompetitors(projectId: string) {
      return state.projectCompetitors.get(projectId) ?? [];
    },
    async saveCompetitorSnapshot(input: SaveCompetitorSnapshotInput) {
      const id = randomUUID();
      state.competitorSnapshots.push({ id, ...input });
      return id;
    },
    async saveIndexChecks(records: readonly IndexCheckRecord[]) {
      for (const record of records) {
        state.indexChecks.push({
          ...record,
          checkedAt: record.checkedAt ?? new Date(),
        });
      }
      return records.length;
    },
    async saveDomainFacts(records: readonly DomainFactRecord[]) {
      for (const record of records) {
        const prev = state.domainFacts.get(record.domain);
        state.domainFacts.set(record.domain, {
          domain: record.domain,
          iks: record.iks ?? prev?.iks ?? null,
          iksCheckedAt: record.iksCheckedAt ?? prev?.iksCheckedAt ?? null,
          ssl: record.ssl ?? prev?.ssl ?? null,
          whoisCreated: record.whoisCreated ?? prev?.whoisCreated ?? null,
          firstIndexedHint: record.firstIndexedHint ?? prev?.firstIndexedHint ?? null,
          checkedAt: record.checkedAt ?? new Date(),
        });
      }
      return records.length;
    },
    async saveDomainMirrors(record: DomainMirrorsRecord) {
      state.domainMirrors.set(record.domain, {
        ...record,
        checkedAt: record.checkedAt ?? new Date(),
      });
    },
    async saveSubdomains(records) {
      for (const record of records) {
        state.subdomains.set(`${record.domain}|${record.subdomain}`, {
          ...record,
          checkedAt: record.checkedAt ?? new Date(),
        });
      }
      return records.length;
    },
    async listTrafficDaily(projectId, query) {
      return state.trafficDaily
        .filter(
          (row) =>
            row.projectId === projectId &&
            row.date >= query.from &&
            row.date <= query.to &&
            (query.source === undefined || row.source === query.source),
        )
        .map(({ date, source, channel, sessions, users, goals }) => ({
          date,
          source,
          channel,
          sessions,
          users,
          goals,
        }));
    },
    async saveTrafficDaily(rows) {
      for (const row of rows) {
        const index = state.trafficDaily.findIndex(
          (item) =>
            item.projectId === row.projectId &&
            item.date === row.date &&
            item.source === row.source &&
            item.channel === (row.channel ?? "all"),
        );
        const entry = { ...row, channel: row.channel ?? "all" } as never;
        if (index >= 0) state.trafficDaily[index] = entry;
        else state.trafficDaily.push(entry);
      }
      return rows.length;
    },
    async saveWebmasterDaily(rows) {
      for (const row of rows) {
        const index = state.webmasterDaily.findIndex((item) => item.projectId === row.projectId && item.date === row.date);
        const entry = row as never;
        if (index >= 0) state.webmasterDaily[index] = entry;
        else state.webmasterDaily.push(entry);
      }
      return rows.length;
    },
    async listWebmasterDaily(projectId, query) {
      return state.webmasterDaily
        .filter(
          (row) => row.projectId === projectId && row.date >= query.from && row.date <= query.to,
        )
        .map(({ date, impressions, clicks }) => ({ date, impressions, clicks }));
    },
    async listDomainFacts(domains) {
      const allowed = domains && domains.length > 0 ? new Set(domains) : null;
      return [...state.domainFacts.values()]
        .filter((row) => allowed === null || allowed.has(row.domain))
        .map<DomainFactRow>((row) => ({
          domain: row.domain,
          iks: row.iks ?? null,
          iksCheckedAt: row.iksCheckedAt ?? null,
          ssl: row.ssl ?? null,
          whoisCreated: row.whoisCreated ?? null,
          firstIndexedHint: row.firstIndexedHint ?? null,
          checkedAt: row.checkedAt ?? new Date(),
        }));
    },
    async saveFilterChecks(records: readonly FilterCheckRecord[]) {
      for (const record of records) {
        state.filterChecks.push({
          id: randomUUID(),
          projectId: record.projectId,
          url: record.url,
          signals: record.signals,
          verdict: record.verdict,
          confidence: record.confidence,
          baseline: record.baseline,
          checkedAt: record.checkedAt ?? new Date(),
        });
      }
      return records.length;
    },
    async listFilterChecks(projectId: string, query: ListFilterChecksQuery = {}) {
      return state.filterChecks
        .filter((row) => row.projectId === projectId)
        .filter((row) => query.since === undefined || row.checkedAt >= query.since)
        .filter(
          (row) =>
            query.urls === undefined ||
            query.urls.length === 0 ||
            (row.url !== null && query.urls.includes(row.url)),
        )
        .sort((left, right) => right.checkedAt.getTime() - left.checkedAt.getTime());
    },
    async findNeuroSession(projectId: string | null, engine: Engine): Promise<ResolvedSession | { missing: true }> {
      const candidates = state.browserSessions.filter(
        (session) => session.purpose === "neuro" && session.engine === engine,
      );
      if (projectId !== null) {
        const projectScoped = candidates.find((session) => session.projectId === projectId);
        if (projectScoped) return { session: projectScoped, scope: "project" };
      }
      const workspaceScoped = candidates.find((session) => session.projectId === null);
      if (workspaceScoped) return { session: workspaceScoped, scope: "workspace" };
      return { missing: true };
    },
    async findNeuroPromptSet(projectId: string, name: string) {
      return (
        state.neuroPromptSets.find(
          (set) => set.projectId === projectId && set.name === name,
        ) ?? null
      );
    },
    async getNeuroPromptSet(setId: string) {
      return state.neuroPromptSets.find((set) => set.id === setId) ?? null;
    },
    async createNeuroPromptSet(record: NeuroPromptSetRecord) {
      const id = randomUUID();
      state.neuroPromptSets.push({
        id,
        projectId: record.projectId,
        name: record.name,
        brand: record.brand,
        domain: record.domain,
        competitors: [...(record.competitors ?? [])],
        region: record.region ?? null,
        language: record.language ?? "ru",
      });
      return id;
    },
    async upsertNeuroPrompts(setId: string, prompts: readonly NeuroPromptRecord[]) {
      const existing = state.neuroPrompts.filter((prompt) => prompt.setId === setId);
      const byText = new Set(existing.map((prompt) => prompt.text));
      let nextPriority = existing.length;
      for (const prompt of prompts) {
        const text = prompt.text.trim();
        if (byText.has(text)) continue;
        state.neuroPrompts.push({
          id: randomUUID(),
          setId,
          text,
          intentName: prompt.intentName ?? null,
          variations: [...(prompt.variations ?? [])],
          intentTag: prompt.intentTag ?? null,
          priority: prompt.priority ?? nextPriority,
          status: "active",
        });
        byText.add(text);
        nextPriority += 1;
      }
      return state.neuroPrompts
        .filter((prompt) => prompt.setId === setId)
        .sort((left, right) => left.priority - right.priority || left.text.localeCompare(right.text));
    },
    async updateNeuroPrompt(setId: string, promptId: string, patch: {
      text?: string;
      intentName?: string | null;
      intentTag?: string | null;
      variations?: readonly string[];
      priority?: number;
      status?: "active" | "paused";
    }) {
      const prompt = state.neuroPrompts.find((row) => row.id === promptId && row.setId === setId);
      if (!prompt) return null;
      if (patch.text !== undefined) prompt.text = patch.text.trim();
      if (patch.intentName !== undefined) prompt.intentName = patch.intentName;
      if (patch.intentTag !== undefined) prompt.intentTag = patch.intentTag;
      if (patch.variations !== undefined) prompt.variations = [...patch.variations];
      if (patch.priority !== undefined) prompt.priority = patch.priority;
      if (patch.status !== undefined) prompt.status = patch.status;
      return { ...prompt };
    },
    async listNeuroPrompts(setId: string, limit = 20) {
      return state.neuroPrompts
        .filter((prompt) => prompt.setId === setId)
        .sort((left, right) => left.priority - right.priority || left.text.localeCompare(right.text))
        .slice(0, limit);
    },
    async saveAiChecks(records: readonly AiCheckRecord[]) {
      for (const record of records) {
        state.aiChecks.push({
          ...record,
          id: randomUUID(),
          checkedAt: record.checkedAt ?? new Date(),
        });
      }
      return records.length;
    },
    async listNeuroPromptSets(projectId: string) {
      return state.neuroPromptSets.filter((set) => set.projectId === projectId);
    },
    async listAiChecks(query) {
      return readChecks(query);
    },
    async countAiChecks(projectId: string) {
      return readChecks({ projectId, limit: 1_000_000 }).length;
    },
    async listDomainCitationCounts(projectId: string, since: Date) {
      const rows = readChecks({ projectId, since, statuses: ["ok"], limit: 1_000_000 });
      const byDomain = new Map<string, { citations: number; checks: Set<string> }>();
      for (const row of rows) {
        for (const source of row.sources) {
          if (source.domain === null) continue;
          const entry = byDomain.get(source.domain) ?? { citations: 0, checks: new Set<string>() };
          entry.citations += 1;
          entry.checks.add(row.id);
          byDomain.set(source.domain, entry);
        }
      }
      return [...byDomain.entries()]
        .map(([domain, entry]) => ({
          domain,
          citations: entry.citations,
          checks: entry.checks.size,
        }))
        .sort((left, right) => right.citations - left.citations);
    },
    async saveNeuroMetricsDaily(records) {
      for (const record of records) {
        const index = state.neuroMetrics.findIndex(
          (row) =>
            row.projectId === record.projectId &&
            row.setId === record.setId &&
            row.engine === record.engine &&
            row.date === record.date,
        );
        if (index >= 0) {
          state.neuroMetrics[index] = { ...record, id: state.neuroMetrics[index]!.id };
        } else {
          state.neuroMetrics.push({ ...record, id: randomUUID() });
        }
      }
      return records.length;
    },
    async upsertNeuroEngineHealth(record) {
      const index = state.neuroEngineHealth.findIndex((row) => row.engine === record.engine);
      const row = {
        engine: record.engine,
        status: record.status,
        reason: record.reason ?? null,
        driftPercent: record.driftPercent ?? null,
        lastCanaryAt: record.lastCanaryAt ?? new Date(),
        updatedAt: new Date(),
      };
      if (index >= 0) state.neuroEngineHealth[index] = row;
      else state.neuroEngineHealth.push(row);
    },
    async listNeuroEngineHealth() {
      return [...state.neuroEngineHealth];
    },
    async getNeuroEngineHealth(engine: string) {
      return state.neuroEngineHealth.find((row) => row.engine === engine) ?? null;
    },
    async listNeuroMetricsDaily(query) {
      return state.neuroMetrics
        .filter((row) => row.projectId === query.projectId)
        .filter((row) => query.setId === undefined || row.setId === query.setId)
        .filter(
          (row) => !query.engines || query.engines.length === 0 || query.engines.includes(row.engine),
        )
        .filter((row) => query.since === undefined || row.date >= query.since)
        .filter((row) => query.until === undefined || row.date <= query.until)
        .sort((left, right) => left.date.localeCompare(right.date) || left.engine.localeCompare(right.engine))
        .slice(0, query.limit ?? 1_000);
    },
    async listNeuroSessions(projectId: string | null) {
      return state.browserSessions.filter(
        (session) =>
          session.purpose === "neuro" &&
          (projectId === null ? session.projectId === null : session.projectId === projectId || session.projectId === null),
      );
    },
    async markSessionStatus(sessionId: string, status: BrowserSessionRow["status"], lastError?: string) {
      const session = state.browserSessions.find((row) => row.id === sessionId);
      if (session === undefined) return;
      session.status = status;
      session.lastError = lastError ?? null;
      if (status === "active") session.lastSuccessAt = new Date();
    },
    async listPositionSnapshots(input) {
      const now = input.now ?? new Date();
      const cutoff = new Date(now.getTime() - input.windowDays * 24 * 60 * 60 * 1000)
        .toISOString()
        .slice(0, 10);
      return state.positionSnapshots.filter((snapshot) => snapshot.date >= cutoff);
    },
    async listProjectKeywordTargets() {
      return state.keywordTargets;
    },
    async getLatestCrawlGraph() {
      return state.crawlGraph;
    },
    async saveAuditSnapshot(input) {
      const row: ProjectSnapshotRow = {
        id: randomUUID(),
        projectId: input.projectId,
        date: new Date().toISOString().slice(0, 10),
        label: "Audit snapshot",
        kind: "scheduled",
        data: input.data,
        runId: input.runId,
        createdBy: "memory-user",
        createdAt: new Date(),
      };
      state.projectSnapshots.push(row);
      return row;
    },
    async listAuditSnapshots(projectId, limit = 10) {
      return state.projectSnapshots
        .filter((row) => row.projectId === projectId && row.label === "Audit snapshot")
        .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime())
        .slice(0, limit);
    },
    async upsertTodoTasks(input) {
      let written = 0;
      for (const task of input.tasks) {
        const key = `${input.projectId}|${task.taskKey}`;
        const prev = state.todoTasks.get(key);
        const reopen =
          prev !== undefined && (prev.status === "done" || prev.status === "resolved_auto");
        state.todoTasks.set(key, {
          ...task,
          projectId: input.projectId,
          status: prev ? (reopen ? "open" : prev.status) : "open",
          firstSeenRun: prev?.firstSeenRun ?? input.runId,
          lastSeenRun: input.runId,
        });
        written += 1;
      }
      return written;
    },
    async listTodoTasks(projectId: string, statuses: readonly string[] = ["open", "in_progress"]) {
      const allowed = new Set(statuses);
      const rows: TodoTaskRow[] = [];
      for (const [key, task] of state.todoTasks) {
        if (task.projectId !== projectId) continue;
        if (!allowed.has(task.status)) continue;
        rows.push({
          id: key,
          taskKey: task.taskKey,
          ruleId: task.ruleId ?? null,
          scope: task.scope,
          scopeRef: task.scopeRef ?? null,
          titleRu: task.titleRu,
          priority: task.priority,
          affected: [...task.affected],
          status: task.status,
          dueDate: null,
        });
      }
      return rows.sort((left, right) => right.priority - left.priority);
    },
    async emitNotification(input) {
      state.emittedNotifications.push(input);
      return null;
    },
    async listKeywordsBySet(setId, projectId, limit = 5_000) {
      return state.keywordRows
        .filter((row) => row.setId === setId && row.projectId === projectId)
        .slice(0, limit);
    },
    async listWordstatFrequencies(input) {
      const wanted = new Set(
        input.phrases.map((phrase) => phrase.trim().toLowerCase()).filter(Boolean),
      );
      return state.wordstatFrequencies.filter(
        (row) => row.region === input.region && wanted.has(row.phrase.trim().toLowerCase()),
      );
    },
    async replaceClusters(input: ReplaceClustersInput): Promise<ReplaceClustersResult> {
      const removed = state.clusters.filter(
        (cluster) =>
          cluster.projectId === input.projectId &&
          cluster.method === input.method &&
          cluster.setId === input.setId &&
          cluster.region === input.region &&
          cluster.engine === input.engine,
      );
      const removedIds = new Set(removed.map((cluster) => cluster.id));
      state.clusters = state.clusters.filter((cluster) => !removedIds.has(cluster.id));
      state.clusterItems = state.clusterItems.filter((item) => !removedIds.has(item.clusterId));

      let items = 0;
      for (const draft of input.clusters) {
        const id = randomUUID();
        state.clusters.push({
          id,
          projectId: input.projectId,
          setId: input.setId,
          method: input.method,
          threshold: draft.threshold,
          region: input.region,
          engine: input.engine,
          status: draft.status,
        });
        for (const keywordId of draft.keywordIds) {
          state.clusterItems.push({ clusterId: id, keywordId, status: draft.itemStatus });
          items += 1;
        }
      }
      return { clusters: input.clusters.length, items };
    },
    async saveQueryMetrics(rows: readonly QueryMetricRecord[]) {
      for (const row of rows) {
        const index = state.queryMetrics.findIndex(
          (existing) =>
            existing.keywordId === row.keywordId && existing.region === row.region,
        );
        if (index >= 0) {
          state.queryMetrics[index] = { ...row };
        } else {
          state.queryMetrics.push({ ...row });
        }
      }
      return rows.length;
    },
    async appendRunManifestItem(runId: string, key: string, item: unknown) {
      const byKey = state.manifestItems.get(runId) ?? new Map<string, unknown[]>();
      const list = byKey.get(key) ?? [];
      list.push(item);
      byKey.set(key, list);
      state.manifestItems.set(runId, byKey);
    },
    async replaceProjectEmbeddings(input) {
      const byRef = state.embeddings.get(input.projectId) ?? new Map();
      for (const [ref, row] of byRef) {
        if (row.model === input.model && (input.kind === undefined || row.kind === input.kind)) byRef.delete(ref);
      }
      for (const row of input.rows) {
        byRef.set(row.docRef, { model: input.model, kind: row.kind, embedding: [...row.embedding] });
      }
      state.embeddings.set(input.projectId, byRef);
      return input.rows.length;
    },
    async searchProjectEmbeddings(input) {
      const byRef = state.embeddings.get(input.projectId);
      if (!byRef) return [];
      const score = (a: readonly number[], b: readonly number[]): number => {
        let dot = 0;
        let na = 0;
        let nb = 0;
        for (let i = 0; i < Math.min(a.length, b.length); i += 1) {
          const x = a[i] ?? 0;
          const y = b[i] ?? 0;
          dot += x * y;
          na += x * x;
          nb += y * y;
        }
        return na === 0 || nb === 0 ? 0 : dot / (Math.sqrt(na) * Math.sqrt(nb));
      };
      return [...byRef.entries()]
        .filter(([, row]) => row.model === input.model && (input.kind === undefined || row.kind === input.kind))
        .map(([docRef, row]) => ({ docRef, similarity: score(input.embedding, row.embedding) }))
        .sort((a, b) => b.similarity - a.similarity)
        .slice(0, input.limit ?? 12);
    },
    async hasProjectEmbeddings(projectId) {
      return (state.embeddings.get(projectId)?.size ?? 0) > 0;
    },
    async getImportFile(id) {
      const file = state.importFiles.get(id);
      if (!file) return null;
      return {
        id: file.id,
        projectId: file.projectId,
        kind: file.kind as "topvisor" | "keywords" | "urls" | "generic",
        originalName: file.originalName,
        path: file.path,
      };
    },
    async updateImportFileStats(id, stats) {
      const file = state.importFiles.get(id);
      if (file) Object.assign(file, stats);
    },
    async saveTopvisorPositions(input) {
      state.topvisorPositions.push({ projectId: input.projectId, rows: [...input.rows] });
      return { setId: "topvisor-set", saved: input.rows.length, updated: 0 };
    },
    async upsertUrlGroup(input) {
      const existing = state.urlGroups.find(
        (group) => group.projectId === input.projectId && group.name === input.name,
      );
      if (existing) {
        existing.urls = [...input.urls];
        return { id: existing.name, created: false };
      }
      const group = { projectId: input.projectId, name: input.name, urls: [...input.urls] };
      state.urlGroups.push(group);
      return { id: group.name, created: true };
    },
    async createProjectEvent(input) {
      const id = randomUUID();
      state.projectEvents.push({
        id,
        projectId: input.projectId,
        date: input.date,
        title: input.title,
        kind: input.kind,
        description: input.description ?? null,
        urlGroupId: input.urlGroupId ?? null,
      });
      return id;
    },
    async listProjectEvents(input) {
      return state.projectEvents
        .filter((event) => event.projectId === input.projectId)
        .filter((event) => input.since === undefined || event.date >= input.since)
        .sort((left, right) => right.date.localeCompare(left.date))
        .slice(0, input.limit ?? 100)
        .map((event) => ({
          id: event.id,
          date: event.date,
          title: event.title,
          kind: event.kind,
          description: event.description ?? null,
          urlGroupId: event.urlGroupId ?? null,
        }));
    },
    async deleteProjectChecked(input) {
      const domain = state.projectDomains.get(input.projectId);
      if (!domain) return { deleted: false, reason: "project_not_found" };
      if (domain.toLowerCase() !== input.confirmDomain.trim().toLowerCase()) {
        return { deleted: false, reason: "domain_mismatch" };
      }
      state.projectDomains.delete(input.projectId);
      return { deleted: true };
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
    runId: null,
    url: page.url,
    finalUrl: page.finalUrl ?? page.url,
    status: page.status ?? 200,
    depth: page.depth ?? 0,
    rendered: page.rendered ?? false,
    evidenceRef: page.evidenceRef ?? null,
    meta: page.meta ?? {},
  });
}

export interface TestJobOptions {
  kind?: ClaimedJob["kind"];
  payload?: Record<string, unknown>;
  lane?: ClaimedJob["lane"];
  method?: ClaimedJob["method"];
  runStatus?: string;
  manifest?: Record<string, unknown>;
  reportsDir?: string;
  evidenceDir?: string;
  /** Дополнительные переменные окружения для шага (ключи интеграций и т.п.). */
  env?: Record<string, string>;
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
    method: options.method ?? null,
    unitIndex: 0,
    attempts: 1,
    maxAttempts: 3,
    costEstimate: 1,
  };
  const controller = new AbortController();
  const queue = {
    getWorkspaceId: async () => "workspace-test",
    withWorkspace: async <T>(_workspaceId: string, operation: () => Promise<T>): Promise<T> => operation(),
    isCancelRequested: async () => false,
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
      EVIDENCE_DIR: options.evidenceDir ?? "C:/Temp/opencode/handler-evidence",
      ...options.env,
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
