import {
  appendRunManifestItem,
  clearCrawlResults,
  deleteEvidenceObjects,
  findSerpCache,
  getActiveScoringConfig,
  getDictionary,
  getLatestCrawlGraph,
  getProjectDomain,
  getScore,
  insertCrawlLinks,
  insertCrawlPage,
  insertReportEvidenceRefs,
  listCrawlPages,
  listDomainFacts,
  listExpiredEvidence,
  listFilterChecks,
  listFindings,
  listKeywordsBySet,
  listPositionSnapshots,
  listProjectCompetitors,
  listProjectKeywordTargets,
  listTrackedKeywords,
  listTrafficDaily,
  listWebmasterDaily,
  listWordstatFrequencies,
  recordEvidenceObject,
  releaseEvidenceObjects,
  replaceClusters,
  replaceFindings,
  replacePageScores,
  replaceReport,
  replaceScore,
  saveCompetitorSnapshot,
  saveDiscoveryPositions,
  saveDomainFacts,
  saveDomainMirrors,
  saveFilterChecks,
  saveIndexChecks,
  saveKeywordSet,
  saveQueryMetrics,
  saveSerpCache,
  saveSerpPositions,
  saveSubdomains,
  sumEvidenceBytes,
  updateRunManifest,
  upsertCompetitorCandidates,
  upsertTodoTasks,
  type ActiveScoringConfig,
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
  type ListFilterChecksQuery,
  type ListPositionSnapshotsInput,
  type ListWordstatFrequenciesInput,
  type PositionSnapshotRow,
  type ProjectCompetitorRow,
  type QueryMetricRecord,
  type RecordedEvidence,
  type ReplaceClustersInput,
  type ReplaceClustersResult,
  type ReportEvidenceRefRecord,
  type ReportRecord,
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
  type SubdomainRecord,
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
  listFindings(runId: string): Promise<FindingRow[]>;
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
  ): Promise<SerpCacheRow | null>;
  /** §11.7: сохранить выгрузку выдачи. */
  saveSerpCache(record: SerpCacheRecord): Promise<string>;
  /** §11.6: точечные позиции SERP → positions (TopVisor не перезаписывается). */
  saveSerpPositions(input: SaveSerpPositionsInput): Promise<SaveSerpPositionsResult>;
  /** Фразы проекта для режима tracked_keywords. */
  listTrackedKeywords(projectId: string, limit?: number): Promise<TrackedKeywordRow[]>;
  /** Домен проекта (для сравнения «наших» URL в SERP). */
  getProjectDomain(projectId: string): Promise<string | null>;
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
  /** F-T2-07: срезы позиций проекта за окно. */
  listPositionSnapshots(input: ListPositionSnapshotsInput): Promise<PositionSnapshotRow[]>;
  /** F-T2-07: назначенные целевые URL проекта. */
  listProjectKeywordTargets(
    projectId: string,
    keywordSetId?: string | null,
  ): Promise<KeywordTargetRow[]>;
  /** F-T2-07: граф последнего краула проекта (null — краула не было). */
  getLatestCrawlGraph(projectId: string): Promise<CrawlGraphRow | null>;
  /** F-T2-07: upsert TO DO с lifecycle §16.3. */
  upsertTodoTasks(input: UpsertTodoTasksInput): Promise<number>;
  /** F-T2-08: фразы набора (вход кластеризации по ТОП). */
  listKeywordsBySet(setId: string, projectId: string, limit?: number): Promise<KeywordRow[]>;
  /** F-T2-08: частоты Wordstat из глобального кэша (phrase+region). */
  listWordstatFrequencies(input: ListWordstatFrequenciesInput): Promise<WordstatFrequencyRow[]>;
  /** F-T2-08: перезапись clusters/cluster_items для той же комбинации. */
  replaceClusters(input: ReplaceClustersInput): Promise<ReplaceClustersResult>;
  /** F-T2-09: upsert query_metrics по (keywordId, region). */
  saveQueryMetrics(rows: readonly QueryMetricRecord[]): Promise<number>;
  /** Атомарно дописать элемент в массив manifest.<key> (multi-unit SERP). */
  appendRunManifestItem(runId: string, key: string, item: unknown): Promise<void>;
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
    listFindings: (runId) => listFindings(db, runId),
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
    findSerpCache: (lookup, maxAgeMs, now) => findSerpCache(db, lookup, maxAgeMs, now),
    saveSerpCache: (record) => saveSerpCache(db, record),
    saveSerpPositions: (input) => saveSerpPositions(db, input),
    listTrackedKeywords: (projectId, limit) => listTrackedKeywords(db, projectId, limit),
    getProjectDomain: (projectId) => getProjectDomain(db, projectId),
    saveDiscoveryPositions: (input) => saveDiscoveryPositions(db, input),
    upsertCompetitorCandidates: (records) => upsertCompetitorCandidates(db, records),
    listProjectCompetitors: (projectId) => listProjectCompetitors(db, projectId),
    saveCompetitorSnapshot: (input) => saveCompetitorSnapshot(db, input),
    saveIndexChecks: (records) => saveIndexChecks(db, records),
    saveDomainFacts: (records) => saveDomainFacts(db, records),
    saveDomainMirrors: (record) => saveDomainMirrors(db, record),
    saveSubdomains: (records) => saveSubdomains(db, records),
    listTrafficDaily: (projectId, query) => listTrafficDaily(db, projectId, query),
    listWebmasterDaily: (projectId, query) => listWebmasterDaily(db, projectId, query),
    listDomainFacts: (domains) => listDomainFacts(db, domains),
    saveFilterChecks: (records) => saveFilterChecks(db, records),
    listFilterChecks: (projectId, query) => listFilterChecks(db, projectId, query),
    listPositionSnapshots: (input) => listPositionSnapshots(db, input),
    listProjectKeywordTargets: (projectId, keywordSetId) =>
      listProjectKeywordTargets(db, projectId, keywordSetId),
    getLatestCrawlGraph: (projectId) => getLatestCrawlGraph(db, projectId),
    upsertTodoTasks: (input) => upsertTodoTasks(db, input),
    listKeywordsBySet: (setId, projectId, limit) => listKeywordsBySet(db, setId, projectId, limit),
    listWordstatFrequencies: (input) => listWordstatFrequencies(db, input),
    replaceClusters: (input) => replaceClusters(db, input),
    saveQueryMetrics: (rows) => saveQueryMetrics(db, rows),
    appendRunManifestItem: (runId, key, item) => appendRunManifestItem(db, runId, key, item),
  };
}
