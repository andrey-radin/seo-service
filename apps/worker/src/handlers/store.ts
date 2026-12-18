import type { Engine, MasterKey } from "@seo/shared";
import { getProjectCredentialSecret, getProjectIntegration, type ProjectCredentialProvider, type ProjectIntegrationBinding } from "@seo/db";
import {
  appendRunManifestItem,
  clearCrawlResults,
  countAiChecks,
  createNeuroPromptSet,
  deleteEvidenceObjects,
  hasProjectEmbeddings,
  getImportFile,
  updateImportFileStats,
  saveTopvisorPositions,
  upsertUrlGroup,
  createProjectEvent,
  listProjectEvents,
  deleteProjectChecked,
  emitNotification,
  replaceProjectEmbeddings,
  searchProjectEmbeddings,
  findNeuroPromptSet,
  findNeuroSession,
  findSerpCache,
  findWorkspaceSerpCache,
  getProjectWorkspaceId,
  getNeuroPromptSet,
  getActiveScoringConfig,
  getDictionary,
  getLatestCrawlGraph,
  getLatestRunWithFindings,
  getProjectDomain,
  getProjectRegion,
  getScore,
  insertCrawlLinks,
  insertCrawlPage,
  insertReportEvidenceRefs,
  listAiChecks,
  listNeuroEngineHealth,
  getNeuroEngineHealth,
  upsertNeuroEngineHealth,
  listCrawlPages,
  latestRunIdWithCrawlPages,
  listDomainCitationCounts,
  listDomainFacts,
  listExpiredEvidence,
  listFilterChecks,
  listFindings,
  listKeywordsBySet,
  listNeuroMetricsDaily,
  listNeuroPrompts,
  listNeuroPromptSets,
  updateNeuroPrompt,
  listNeuroSessions,
  listPositionSnapshots,
  listRunAuditSnapshots,
  saveRunAuditSnapshot,
  listProjectCompetitors,
  listProjectKeywordTargets,
  listTodoTasks,
  listTrackedKeywords,
  listTrafficDaily,
  listWebmasterDaily,
  listWordstatFrequencies,
  markSessionStatus,
  recordEvidenceObject,
  releaseEvidenceObjects,
  replaceClusters,
  replaceFindings,
  replacePageScores,
  replaceReport,
  replaceScore,
  saveAiChecks,
  saveCompetitorSnapshot,
  saveDiscoveryPositions,
  saveDomainFacts,
  saveDomainMirrors,
  saveFilterChecks,
  saveIndexChecks,
  saveKeywordSet,
  saveNeuroMetricsDaily,
  saveQueryMetrics,
  saveWordstatFrequencies,
  saveTrafficDaily,
  saveWebmasterDaily,
  saveSerpCache,
  saveSerpPositions,
  saveSubdomains,
  sumEvidenceBytes,
  updateRunManifest,
  upsertCompetitorCandidates,
  upsertNeuroPrompts,
  upsertTodoTasks,
  type ActiveScoringConfig,
  type AiCheckRecord,
  type AiCheckRow,
  type BrowserSessionRow,
  type CompetitorCandidateRecord,
  type CrawlGraphRow,
  type CrawlLinkRecord,
  type CrawlPageRecord,
  type CrawlPageRow,
  type Database,
  type DictionaryKind,
  type DictionaryRow,
  type DomainFactRecord,
  type DomainFactRow,
  type DomainCitationCountRow,
  type DomainMirrorsRecord,
  type EvidenceObjectRecord,
  type EvidenceRow,
  type FilterCheckRecord,
  type FilterCheckRow,
  type FindingRecord,
  type FindingRow,
  type IndexCheckRecord,
  type KeywordInsert,
  type KeywordRow,
  type KeywordTargetRow,
  type ListAiChecksQuery,
  type ListFilterChecksQuery,
  type ListNeuroMetricsQuery,
  type ListPositionSnapshotsInput,
  type ListWordstatFrequenciesInput,
  type NeuroMetricDailyRecord,
  type NotificationInput,
  type NeuroMetricDailyRow,
  type NeuroPromptRecord,
  type NeuroPromptRow,
  type NeuroPromptSetRecord,
  type NeuroPromptSetRow,
  type PositionSnapshotRow,
  type ProjectSnapshotRow,
  type ProjectCompetitorRow,
  type QueryMetricRecord,
  type SaveWordstatFrequenciesInput,
  type RecordedEvidence,
  type ReplaceClustersInput,
  type ReplaceClustersResult,
  type ReportEvidenceRefRecord,
  type ReportRecord,
  type ResolvedSession,
  type SavedKeywordSet,
  type SaveCompetitorSnapshotInput,
  type SaveDiscoveryPositionsInput,
  type SaveSerpPositionsInput,
  type SaveSerpPositionsResult,
  type ScoreRecord,
  type ScoreRow,
  type SerpCacheLookup,
  type SerpCacheRecord,
  type SerpCacheRow,
  type WorkspaceSerpCacheRow,
  type SubdomainRecord,
  type TodoTaskRow,
  type TrackedKeywordRow,
  type TrafficDailyQuery,
  type TrafficDailyRow,
  type UpsertTodoTasksInput,
  type WebmasterDailyRow,
  type WordstatFrequencyRow,
} from "@seo/db";

/**
 * Порт доменного хранилища для обработчиков worker-а: обработчик не знает про
 * SQL, тесты подменяют стор в памяти (как WorkerQueue для очереди).
 */
export interface DomainStore {
  clearCrawlResults(runId: string, ruleIds: readonly string[]): Promise<void>;
  getActiveScoringConfig(): Promise<ActiveScoringConfig | null>;
  insertCrawlPage(runId: string, page: CrawlPageRecord): Promise<string>;
  insertCrawlLinks(runId: string, links: readonly CrawlLinkRecord[]): Promise<number>;
  replaceFindings(
    runId: string,
    ruleIds: readonly string[],
    entries: readonly FindingRecord[],
  ): Promise<number>;
  replaceScore(runId: string, score: ScoreRecord): Promise<string>;
  /** F-T2-11: per-page скоры одного kind (scope=page) в рамках run-а. */
  replacePageScores(
    runId: string,
    kind: ScoreRecord["kind"],
    records: readonly ScoreRecord[],
  ): Promise<number>;
  listCrawlPages(runId: string, limit?: number): Promise<CrawlPageRow[]>;
  /** id последнего прогона проекта с crawl_pages (semantic_similarity). */
  latestCrawlRunId(projectId: string): Promise<string | null>;
  listFindings(runId: string): Promise<FindingRow[]>;
  /** Последний запуск проекта, у которого есть находки (как в обзоре проекта). */
  getLatestRunWithFindings(projectId: string): Promise<{ runId: string } | null>;
  getScore(runId: string, kind?: ScoreRecord["kind"]): Promise<ScoreRow | null>;
  replaceReport(runId: string, report: ReportRecord): Promise<string>;
  updateRunManifest(runId: string, patch: Record<string, unknown>): Promise<void>;
  getDictionary(kind: DictionaryKind): Promise<DictionaryRow | null>;
  /** F-T1-06: сохранить набор фраз (keyword_sets + keywords). */
  saveKeywordSet(input: {
    projectId: string;
    name: string;
    source?: "manual" | "import" | "suggest" | "wordstat" | "webmaster" | "gsc" | "competitor";
    keywords: readonly KeywordInsert[];
  }): Promise<SavedKeywordSet>;
  /** §7.2: зарегистрировать evidence в CAS (дедуп по sha256, refcount +1). */
  recordEvidence(record: EvidenceObjectRecord): Promise<RecordedEvidence>;
  /** §7.2: снять ссылки (перекраул run-а), refcount не уходит в минус. */
  releaseEvidence(shas: readonly string[]): Promise<number>;
  /** §5.8: привязать evidence к отчёту; evidence_complete пересчитывают триггеры. */
  insertReportEvidenceRefs(
    reportId: string,
    refs: readonly ReportEvidenceRefRecord[],
  ): Promise<number>;
  /** §7.6: удалить строки evidence (файлы удаляет вызывающий). */
  deleteEvidence(shas: readonly string[]): Promise<number>;
  /** §7.6: кандидаты на GC — истёк expires_at и refcount = 0. */
  listExpiredEvidence(now: Date, limit?: number): Promise<EvidenceRow[]>;
  /** §7.6: суммарный объём evidence для алерта по диску. */
  getEvidenceUsage(): Promise<{ objects: number; bytes: number }>;
  /** §11.7: свежая запись кэша выдачи (TTL проверяет вызывающий). */
  findSerpCache(
    lookup: SerpCacheLookup,
    maxAgeMs: number,
    now?: Date,
    projectId?: string,
  ): Promise<SerpCacheRow | null>;
  /** Патч v3.8.1 §6: cross-project cache — выдача любого проекта workspace. */
  findWorkspaceSerpCache(
    workspaceId: string,
    lookup: SerpCacheLookup,
    maxAgeMs: number,
    now?: Date,
    excludeProjectId?: string,
  ): Promise<WorkspaceSerpCacheRow | null>;
  /** Workspace проекта (для cross-project cache). */
  getProjectWorkspaceId(projectId: string): Promise<string | null>;
  /** Per-project credential; optional для in-memory stores. */
  getProjectYandexToken?(workspaceId: string, projectId: string, provider: ProjectCredentialProvider, key: MasterKey): Promise<string | null>;
  /** Per-project integration binding. */
  getProjectIntegration?(workspaceId: string, projectId: string): Promise<ProjectIntegrationBinding | null>;
  /** §11.7: сохранить выгрузку выдачи. */
  saveSerpCache(record: SerpCacheRecord): Promise<string>;
  /** §11.6: точечные позиции SERP → positions (TopVisor не перезаписывается). */
  saveSerpPositions(input: SaveSerpPositionsInput): Promise<SaveSerpPositionsResult>;
  /** Фразы проекта для режима tracked_keywords. */
  listTrackedKeywords(projectId: string, limit?: number): Promise<TrackedKeywordRow[]>;
  /** Домен проекта (для сравнения «наших» URL в SERP). */
  getProjectDomain(projectId: string): Promise<string | null>;
  /** GAP-04: регион привязки проекта (куки-регион Wordstat + настройки). */
  getProjectRegion(projectId: string): Promise<{ wordstatRegion: string | null; settingsRegions: string[] } | null>;
  /** §F-T2-04: позиции конкурентов из discovery. */
  saveDiscoveryPositions(input: SaveDiscoveryPositionsInput): Promise<{ setId: string; saved: number }>;
  /** §F-T2-04: кандидаты в конкуренты (status не повышается автоматически). */
  upsertCompetitorCandidates(records: readonly CompetitorCandidateRecord[]): Promise<number>;
  /** §F-T2-04: подтверждённые конкуренты проекта. */
  listProjectCompetitors(projectId: string): Promise<ProjectCompetitorRow[]>;
  /** §F-T2-04: снимок видимости на дату. */
  saveCompetitorSnapshot(input: SaveCompetitorSnapshotInput): Promise<string>;
  /** F-T2-05: результаты проверки индексации (append-only). */
  saveIndexChecks(records: readonly IndexCheckRecord[]): Promise<number>;
  /** F-T2-06: факты по доменам (upsert, null не затирает известное). */
  saveDomainFacts(records: readonly DomainFactRecord[]): Promise<number>;
  /** F-T2-06: зеркала домена. */
  saveDomainMirrors(record: DomainMirrorsRecord): Promise<void>;
  /** F-T2-15: поддомены из CT-логов (upsert по паре domain+subdomain). */
  saveSubdomains(records: readonly SubdomainRecord[]): Promise<number>;
  /** F-T2-17 §17.4: дневная история визитов за окно (Метрика/GSC). */
  listTrafficDaily(projectId: string, query: TrafficDailyQuery): Promise<TrafficDailyRow[]>;
  /** F-T1-18: upsert реальных дневных срезов Метрики/ГSC. */
  saveTrafficDaily(rows: readonly {
    projectId: string;
    date: string;
    source: "metrika" | "gsc";
    channel?: string;
    sessions: number;
    users: number;
  }[]): Promise<number>;
  /** F-T1-07: upsert дневных поисковых срезов Вебмастера. */
  saveWebmasterDaily(rows: readonly { projectId: string; date: string; impressions: number; clicks: number; ctr?: number | null; avgPosition?: number | null; indexedPages?: number | null; crawlErrors?: Record<string, unknown> }[]): Promise<number>;
  /** F-T2-17 §17.4: дневные показы Вебмастера за окно. */
  listWebmasterDaily(
    projectId: string,
    query: { from: string; to: string },
  ): Promise<WebmasterDailyRow[]>;
  /** F-T2-17: факты по доменам (для признака «ИКС = 0»). */
  listDomainFacts(domains?: readonly string[]): Promise<DomainFactRow[]>;
  /** F-T2-17: append-only записи панели признаков. */
  saveFilterChecks(records: readonly FilterCheckRecord[]): Promise<number>;
  /** F-T2-17: история проверок проекта (дедуп 7 дней, UI). */
  listFilterChecks(
    projectId: string,
    query?: ListFilterChecksQuery,
  ): Promise<FilterCheckRow[]>;
  /** F-T2-18 §13.2: резолв нейро-сессии (project → workspace, без fallback). */
  findNeuroSession(
    projectId: string | null,
    engine: Engine,
  ): Promise<ResolvedSession | { missing: true }>;
  /** F-T2-18: набор промптов проекта по имени (`ad-hoc` создаётся по запросу). */
  findNeuroPromptSet(projectId: string, name: string): Promise<NeuroPromptSetRow | null>;
  getNeuroPromptSet(setId: string): Promise<NeuroPromptSetRow | null>;
  createNeuroPromptSet(record: NeuroPromptSetRecord): Promise<string>;
  upsertNeuroPrompts(
    setId: string,
    prompts: readonly NeuroPromptRecord[],
  ): Promise<NeuroPromptRow[]>;
  listNeuroPrompts(setId: string, limit?: number): Promise<NeuroPromptRow[]>;
  /** Точечная правка промпта: текст, интент, вариации, приоритет, пауза. */
  updateNeuroPrompt(
    setId: string,
    promptId: string,
    patch: {
      text?: string;
      intentName?: string | null;
      intentTag?: string | null;
      variations?: readonly string[];
      priority?: number;
      status?: "active" | "paused";
    },
  ): Promise<NeuroPromptRow | null>;
  /** F-T2-18: append-only база проверок (§13.6). */
  saveAiChecks(records: readonly AiCheckRecord[]): Promise<number>;
  /** F-T2-19 §13.6: все наборы проекта — вход дневного агрегата. */
  listNeuroPromptSets(projectId: string): Promise<NeuroPromptSetRow[]>;
  /** F-T2-19: проверки проекта за окно (вход агрегата). */
  listAiChecks(query: ListAiChecksQuery): Promise<AiCheckRow[]>;
  /** F-T2-19: размер накопленной базы проекта. */
  countAiChecks(projectId: string): Promise<number>;
  /** F-T2-19 §13.9: цитирования доменов за окно — знаменатель GEO Rank. */
  listDomainCitationCounts(projectId: string, since: Date): Promise<DomainCitationCountRow[]>;
  /** F-T2-19: идемпотентная запись агрегата. */
  saveNeuroMetricsDaily(records: readonly NeuroMetricDailyRecord[]): Promise<number>;
  /** Патч v3.8.1 §4: статусы парсеров (canary drift). */
  upsertNeuroEngineHealth(record: {
    engine: string;
    status: "ok" | "drifted" | "paused";
    reason?: string | null;
    driftPercent?: number | null;
    lastCanaryAt?: Date;
  }): Promise<void>;
  listNeuroEngineHealth(): Promise<
    Array<{
      engine: string;
      status: "ok" | "drifted" | "paused";
      reason: string | null;
      driftPercent: number | null;
      lastCanaryAt: Date | null;
      updatedAt: Date;
    }>
  >;
  getNeuroEngineHealth(engine: string): Promise<{
    engine: string;
    status: "ok" | "drifted" | "paused";
    reason: string | null;
    driftPercent: number | null;
    lastCanaryAt: Date | null;
    updatedAt: Date;
  } | null>;
  listNeuroMetricsDaily(query: ListNeuroMetricsQuery): Promise<NeuroMetricDailyRow[]>;
  /** F-T2-19 §13.2: нейро-сессии проекта (для health-check). */
  listNeuroSessions(projectId: string | null): Promise<BrowserSessionRow[]>;
  /** F-T2-19 §13.2: статус сессии по итогам health-check. */
  markSessionStatus(
    sessionId: string,
    status: BrowserSessionRow["status"],
    lastError?: string,
  ): Promise<void>;
  /** F-T2-07: срезы позиций проекта за окно. */
  listPositionSnapshots(input: ListPositionSnapshotsInput): Promise<PositionSnapshotRow[]>;
  /** F-T2-07: назначенные целевые URL проекта. */
  listProjectKeywordTargets(
    projectId: string,
    keywordSetId?: string | null,
  ): Promise<KeywordTargetRow[]>;
  /** F-T2-07: граф последнего краула проекта (null — краула не было). */
  getLatestCrawlGraph(projectId: string): Promise<CrawlGraphRow | null>;
  saveAuditSnapshot(input: { runId: string; projectId: string; data: Record<string, unknown> }): Promise<ProjectSnapshotRow>;
  listAuditSnapshots(projectId: string, limit?: number): Promise<ProjectSnapshotRow[]>;
  /** F-T2-07: upsert TO DO с lifecycle §16.3. */
  upsertTodoTasks(input: UpsertTodoTasksInput): Promise<number>;
  /** F-T3-04: открытые TO DO проекта (для agent-чата). */
  listTodoTasks(projectId: string, statuses?: readonly string[]): Promise<TodoTaskRow[]>;
  /** Спека weekly-digest: уведомление в центр проекта (дедуп по deliveryDedupeKey). */
  emitNotification(input: NotificationInput): Promise<unknown>;
  /** F-T2-08: фразы набора (вход кластеризации по ТОП). */
  listKeywordsBySet(setId: string, projectId: string, limit?: number): Promise<KeywordRow[]>;
  /** F-T2-08: частоты Wordstat из глобального кэша (phrase+region). */
  listWordstatFrequencies(input: ListWordstatFrequenciesInput): Promise<WordstatFrequencyRow[]>;
  /** F-T2-08: перезапись clusters/cluster_items для той же комбинации. */
  replaceClusters(input: ReplaceClustersInput): Promise<ReplaceClustersResult>;
  /** F-T2-09: upsert query_metrics по (keywordId, region). */
  saveQueryMetrics(rows: readonly QueryMetricRecord[]): Promise<number>;
  /** F-T2-04: глобальный кэш Wordstat (browser-lane сбор): insert в wordstat_results. */
  saveWordstatFrequencies(input: SaveWordstatFrequenciesInput): Promise<number>;
  /** Атомарно дописать элемент в массив manifest.<key> (multi-unit SERP). */
  appendRunManifestItem(runId: string, key: string, item: unknown): Promise<void>;
  /** F-T3-02: заменить векторы проекта (идемпотентно по project+model). */
  replaceProjectEmbeddings(input: {
    projectId: string;
    model: string;
    rows: readonly {
      docRef: string;
      kind: string;
      title: string;
      contentHash: string;
      embedding: readonly number[];
    }[];
    /** kind-фильтр удаления: page-векторы не затирают doc-векторы той же модели. */
    kind?: string;
  }): Promise<number>;
  /** F-T3-02: косинусный top-K поиск в pgvector. */
  searchProjectEmbeddings(input: {
    projectId: string;
    model: string;
    embedding: readonly number[];
    limit?: number;
    kind?: string;
  }): Promise<Array<{ docRef: string; similarity: number }>>;
  /** F-T3-02: есть ли векторы у проекта (для честного «н/д»). */
  hasProjectEmbeddings(projectId: string): Promise<boolean>;
  /** F-T1-01/02: привязка загруженного файла импорта. */
  getImportFile(id: string): Promise<{
    id: string;
    projectId: string;
    kind: "topvisor" | "keywords" | "urls" | "generic";
    originalName: string;
    path: string | null;
  } | null>;
  updateImportFileStats(
    id: string,
    stats: { rowsTotal: number; rowsOk: number; rowsError: number; status: string },
  ): Promise<void>;
  /** F-T1-01: сохранение позиций TopVisor как канонического источника. */
  saveTopvisorPositions(input: {
    projectId: string;
    setName?: string;
    region: string;
    device: "desktop" | "mobile" | "tablet";
    engine: string;
    rows: readonly {
      phrase: string;
      group?: string | null;
      date: string;
      organicPosition: number | null;
      status: "found" | "not_found" | "unavailable";
    }[];
  }): Promise<{ setId: string; saved: number; updated: number }>;
  /** F-T1-21: создать/обновить группу URL и привязать ключи. */
  upsertUrlGroup(input: {
    projectId: string;
    name: string;
    urls: readonly string[];
    keywordIds?: readonly string[];
  }): Promise<{ id: string; created: boolean }>;
  /** F-T1-22: аннотация на таймлайне проекта. */
  createProjectEvent(input: {
    projectId: string;
    date: string;
    title: string;
    kind: "edit" | "release" | "campaign" | "external" | "todo_done";
    description?: string;
    urlGroupId?: string;
  }): Promise<string>;
  /** F-T1-20: удаление проекта только при совпадении домена подтверждения. */
  deleteProjectChecked(input: {
    projectId: string;
    confirmDomain: string;
  }): Promise<{ deleted: boolean; reason?: string }>;
  /** Аннотации таймлайна проекта (impact-анализ «действие → результат»). */
  listProjectEvents(input: {
    projectId: string;
    since?: string;
    limit?: number;
  }): Promise<Array<{ id: string; date: string; title: string; kind: string; description: string | null; urlGroupId: string | null }>>;
}

export function createDbDomainStore(db: Database): DomainStore {
  return {
    clearCrawlResults: (runId, ruleIds) => clearCrawlResults(db, runId, ruleIds),
    getActiveScoringConfig: () => getActiveScoringConfig(db),
    insertCrawlPage: (runId, page) => insertCrawlPage(db, runId, page),
    insertCrawlLinks: (runId, links) => insertCrawlLinks(db, runId, links),
    replaceFindings: (runId, ruleIds, entries) => replaceFindings(db, runId, ruleIds, entries),
    replaceScore: (runId, score) => replaceScore(db, runId, score),
    replacePageScores: (runId, kind, records) => replacePageScores(db, runId, kind, records),
    listCrawlPages: (runId, limit) => listCrawlPages(db, runId, limit),
    latestCrawlRunId: (projectId) => latestRunIdWithCrawlPages(db, projectId),
    listFindings: (runId) => listFindings(db, runId),
    getLatestRunWithFindings: async (projectId) => {
      const run = await getLatestRunWithFindings(db, projectId);
      return run === null ? null : { runId: run.id };
    },
    getScore: (runId, kind) => getScore(db, runId, kind),
    replaceReport: (runId, report) => replaceReport(db, runId, report),
    updateRunManifest: (runId, patch) => updateRunManifest(db, runId, patch),
    getDictionary: (kind) => getDictionary(db, kind),
    saveKeywordSet: (input) => saveKeywordSet(db, input),
    recordEvidence: (record) => recordEvidenceObject(db, record),
    releaseEvidence: (shas) => releaseEvidenceObjects(db, shas),
    insertReportEvidenceRefs: (reportId, refs) => insertReportEvidenceRefs(db, reportId, refs),
    deleteEvidence: (shas) => deleteEvidenceObjects(db, shas),
    listExpiredEvidence: (now, limit) => listExpiredEvidence(db, now, limit),
    getEvidenceUsage: () => sumEvidenceBytes(db),
    findSerpCache: (lookup, maxAgeMs, now, projectId) =>
      findSerpCache(db, lookup, maxAgeMs, now, projectId),
    findWorkspaceSerpCache: (workspaceId, lookup, maxAgeMs, now, excludeProjectId) =>
      findWorkspaceSerpCache(db, workspaceId, lookup, maxAgeMs, now, excludeProjectId),
    getProjectWorkspaceId: (projectId) => getProjectWorkspaceId(db, projectId),
    getProjectYandexToken: async (workspaceId, projectId, provider, key) => {
      const saved = await getProjectCredentialSecret(db, key, workspaceId, projectId, provider);
      return saved?.token ?? null;
    },
    getProjectIntegration: (workspaceId, projectId) => getProjectIntegration(db, workspaceId, projectId),
    saveSerpCache: (record) => saveSerpCache(db, record),
    saveSerpPositions: (input) => saveSerpPositions(db, input),
    listTrackedKeywords: (projectId, limit) => listTrackedKeywords(db, projectId, limit),
    getProjectDomain: (projectId) => getProjectDomain(db, projectId),
    getProjectRegion: (projectId) => getProjectRegion(db, projectId),
    saveDiscoveryPositions: (input) => saveDiscoveryPositions(db, input),
    upsertCompetitorCandidates: (records) => upsertCompetitorCandidates(db, records),
    listProjectCompetitors: (projectId) => listProjectCompetitors(db, projectId),
    saveCompetitorSnapshot: (input) => saveCompetitorSnapshot(db, input),
    saveIndexChecks: (records) => saveIndexChecks(db, records),
    saveDomainFacts: (records) => saveDomainFacts(db, records),
    saveDomainMirrors: (record) => saveDomainMirrors(db, record),
    saveSubdomains: (records) => saveSubdomains(db, records),
    findNeuroSession: (projectId, engine) => findNeuroSession(db, projectId, engine),
    findNeuroPromptSet: (projectId, name) => findNeuroPromptSet(db, projectId, name),
    getNeuroPromptSet: (setId) => getNeuroPromptSet(db, setId),
    createNeuroPromptSet: (record) => createNeuroPromptSet(db, record),
    upsertNeuroPrompts: (setId, prompts) => upsertNeuroPrompts(db, setId, prompts),
    listNeuroPrompts: (setId, limit) => listNeuroPrompts(db, setId, limit),
    updateNeuroPrompt: (setId, promptId, patch) => updateNeuroPrompt(db, setId, promptId, patch),
    listNeuroPromptSets: (projectId) => listNeuroPromptSets(db, projectId),
    listAiChecks: (query) => listAiChecks(db, query),
    countAiChecks: (projectId) => countAiChecks(db, projectId),
    listDomainCitationCounts: (projectId, since) =>
      listDomainCitationCounts(db, projectId, since),
    saveNeuroMetricsDaily: (records) => saveNeuroMetricsDaily(db, records),
    upsertNeuroEngineHealth: (record) => upsertNeuroEngineHealth(db, record),
    listNeuroEngineHealth: () => listNeuroEngineHealth(db),
    getNeuroEngineHealth: (engine) => getNeuroEngineHealth(db, engine),
    listNeuroMetricsDaily: (query) => listNeuroMetricsDaily(db, query),
    listNeuroSessions: (projectId) => listNeuroSessions(db, projectId),
    markSessionStatus: (sessionId, status, lastError) =>
      markSessionStatus(db, sessionId, status, lastError),
    saveAiChecks: (records) => saveAiChecks(db, records),
    listTrafficDaily: (projectId, query) => listTrafficDaily(db, projectId, query),
    saveTrafficDaily: (rows) => saveTrafficDaily(db, rows),
    saveWebmasterDaily: (rows) => saveWebmasterDaily(db, rows),
    listWebmasterDaily: (projectId, query) => listWebmasterDaily(db, projectId, query),
    listDomainFacts: (domains) => listDomainFacts(db, domains),
    saveFilterChecks: (records) => saveFilterChecks(db, records),
    listFilterChecks: (projectId, query) => listFilterChecks(db, projectId, query),
    listPositionSnapshots: (input) => listPositionSnapshots(db, input),
    listProjectKeywordTargets: (projectId, keywordSetId) =>
      listProjectKeywordTargets(db, projectId, keywordSetId),
    getLatestCrawlGraph: (projectId) => getLatestCrawlGraph(db, projectId),
    saveAuditSnapshot: (input) => saveRunAuditSnapshot(db, input),
    listAuditSnapshots: (projectId, limit) => listRunAuditSnapshots(db, projectId, limit),
    upsertTodoTasks: (input) => upsertTodoTasks(db, input),
    listTodoTasks: (projectId, statuses) => listTodoTasks(db, projectId, statuses),
    emitNotification: (input) => emitNotification(db, input),
    listKeywordsBySet: (setId, projectId, limit) => listKeywordsBySet(db, setId, projectId, limit),
    listWordstatFrequencies: (input) => listWordstatFrequencies(db, input),
    replaceClusters: (input) => replaceClusters(db, input),
    saveQueryMetrics: (rows) => saveQueryMetrics(db, rows),
    saveWordstatFrequencies: (input) => saveWordstatFrequencies(db, input),
    appendRunManifestItem: (runId, key, item) => appendRunManifestItem(db, runId, key, item),
    replaceProjectEmbeddings: (input) => replaceProjectEmbeddings(db, input),
    searchProjectEmbeddings: (input) => searchProjectEmbeddings(db, input),
    hasProjectEmbeddings: (projectId) => hasProjectEmbeddings(db, projectId),
    getImportFile: (id) => getImportFile(db, id),
    updateImportFileStats: (id, stats) => updateImportFileStats(db, id, stats),
    saveTopvisorPositions: (input) => saveTopvisorPositions(db, input),
    upsertUrlGroup: (input) => upsertUrlGroup(db, input),
    createProjectEvent: (input) => createProjectEvent(db, input),
    listProjectEvents: (input) => listProjectEvents(db, input),
    deleteProjectChecked: (input) => deleteProjectChecked(db, input),
  };
}
