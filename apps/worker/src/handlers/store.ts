import {
  clearCrawlResults,
  getActiveScoringConfig,
  getDictionary,
  getScore,
  insertCrawlLinks,
  insertCrawlPage,
  listCrawlPages,
  listFindings,
  replaceFindings,
  replaceReport,
  replaceScore,
  saveKeywordSet,
  updateRunManifest,
  type ActiveScoringConfig,
  type CrawlLinkRecord,
  type CrawlPageRecord,
  type CrawlPageRow,
  type Database,
  type DictionaryKind,
  type DictionaryRow,
  type FindingRecord,
  type FindingRow,
  type KeywordInsert,
  type ReportRecord,
  type SavedKeywordSet,
  type ScoreRecord,
  type ScoreRow,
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
}

export function createDbDomainStore(db: Database): DomainStore {
  return {
    clearCrawlResults: (runId, ruleIds) => clearCrawlResults(db, runId, ruleIds),
    getActiveScoringConfig: () => getActiveScoringConfig(db),
    insertCrawlPage: (runId, page) => insertCrawlPage(db, runId, page),
    insertCrawlLinks: (runId, links) => insertCrawlLinks(db, runId, links),
    replaceFindings: (runId, ruleIds, entries) => replaceFindings(db, runId, ruleIds, entries),
    replaceScore: (runId, score) => replaceScore(db, runId, score),
    listCrawlPages: (runId, limit) => listCrawlPages(db, runId, limit),
    listFindings: (runId) => listFindings(db, runId),
    getScore: (runId, kind) => getScore(db, runId, kind),
    replaceReport: (runId, report) => replaceReport(db, runId, report),
    updateRunManifest: (runId, patch) => updateRunManifest(db, runId, patch),
    getDictionary: (kind) => getDictionary(db, kind),
    saveKeywordSet: (input) => saveKeywordSet(db, input),
  };
}
