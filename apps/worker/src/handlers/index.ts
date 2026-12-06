import { createCrawlHandler, type CrawlHandlerOptions } from "./crawl";
import {
  createCannibalizationHandler,
  type CannibalizationHandlerOptions,
} from "./cannibalization";
import { createChatHandler, type ChatHandlerOptions } from "./chat";
import { createClusterByTopHandler } from "./cluster-by-top";
import { createCompetitorSemanticsHandler } from "./competitor-semantics";
import { createCopywritingHandler, type CopywritingHandlerOptions } from "./copywriting";
import { createContentHandler, type ContentHandlerOptions } from "./content";
import {
  createContentLifecycleHandlers,
  type ContentLifecycleHandlerOptions,
} from "./content-lifecycle";
import { createContentReleaseHandlers, type ContentReleaseHandlerOptions } from "./content-release";
import { createPageDriftHandler } from "./page-drift";
import { createGrowthToolsHandlers, type GrowthToolsHandlerOptions } from "./growth-tools";
import { createSchedulerHandler, type SchedulerHandlerDeps } from "./scheduler";
import {
  createNotificationOutboxHandler,
  type NotificationOutboxHandlerDeps,
} from "./notification-outbox";
import { createStrategyAdvisorHandler, type StrategyAdvisorHandlerDeps } from "./strategy-advisor";
import { createMetatagsHandler, type MetatagsHandlerOptions } from "./metatags";
import { createTopicsHandler, type TopicsHandlerOptions } from "./topics";
import { createExtraAuditHandler, type ExtraAuditOptions } from "./extra-audit";
import { createSemanticSimilarityHandler, type SemanticSimilarityOptions } from "./semantic-similarity";
import { createFiltersHandler, type FiltersHandlerOptions } from "./filters-check";
import {
  createOptimizationScoreHandler,
  type OptimizationScoreHandlerOptions,
} from "./optimization-score";
import { createQueryAnalysisHandler } from "./query-analysis";
import {
  createCompetitorDiscoveryHandler,
} from "./competitors";
import { createEvidenceGcHandler, type EvidenceGcOptions } from "./evidence-gc";
import { createDomainFactsHandler, type DomainFactsHandlerOptions } from "./domain-facts";
import { createIndexingHandler, type IndexingHandlerOptions } from "./indexing";
import { createIntegrationsHandler, type IntegrationsHandlerOptions } from "./integrations";
import { createPsiBulkHandler, type PsiBulkHandlerOptions } from "./psi-bulk";
import { createSpellerHandler, type SpellerHandlerOptions } from "./speller";
import { createLanguageToolHandler, type LanguageToolHandlerOptions } from "./languagetool";
import { createAiBotLogsHandler, type AiBotLogsHandlerOptions } from "./ai-bot-logs";
import { createLlmInterpretHandler, type LlmInterpretOptions } from "./llm-interpret";
import { createMirrorsHandler, type MirrorsHandlerOptions } from "./mirrors";
import { createNeuroCheckHandler, type NeuroHandlerOptions } from "./neuro-check";
import {
  createNeuroAggregateHandler,
  type NeuroAggregateHandlerOptions,
} from "./neuro-aggregate";
import {
  createNeuroSessionHealthHandler,
  type NeuroSessionHealthHandlerOptions,
} from "./neuro-session-health";
import {
  createParserCanaryHandler,
  type ParserCanaryHandlerOptions,
} from "./parser-canary";
import {
  createMonitoringAggregateHandler,
  type MonitoringHandlerOptions,
} from "./monitoring-aggregate";
import { createSubdomainsHandler, type SubdomainsHandlerOptions } from "./subdomains";
import { createLemmaGroupHandler, type LemmaGroupHandlerOptions } from "./lemma-group";
import { createListOpsHandler } from "./list-ops";
import { createNotImplementedHandler } from "./default";
import { createPipelineHandler } from "./pipeline";
import { createReportHandler } from "./report";
import { createSerpHandler, type SerpHandlerOptions } from "./serp";
import { createTechChecksHandler, type TechChecksHandlerOptions } from "./tech-checks";
import { createTextAnalyzerHandler, type TextAnalyzerHandlerOptions } from "./text-analyzer";
import { createToolRunHandler, type ToolRunHandlerOptions } from "./tool-run";
import { createWordstatCollectHandler, type WordstatCollectOptions } from "./wordstat-collect";
import { createEmbeddingBuildHandler, type EmbeddingBuildOptions } from "./embedding-build";
import { createGenericImportHandler, createTopvisorImportHandler } from "./import-tools";
import { createSuggestCollectHandler } from "./suggest-collect";
import { createProjectLifecycleHandler } from "./project-lifecycle";
import { HandlerRegistry, type JobHandler } from "./types";
import type { DomainStore } from "./store";

/**
 * Набор обработчиков: orchestrator пайплайнов всегда, доменные обработчики —
 * когда worker получил доменный стор (main.ts), поверх них — инъекции тестов.
 */

export interface RegistryDeps {
  store: DomainStore;
  crawl?: CrawlHandlerOptions;
  toolRun?: ToolRunHandlerOptions;
  techChecks?: TechChecksHandlerOptions;
  textAnalyzer?: TextAnalyzerHandlerOptions;
  lemmaGroup?: LemmaGroupHandlerOptions;
  evidenceGc?: EvidenceGcOptions;
  serp?: SerpHandlerOptions;
  indexing?: IndexingHandlerOptions;
  domainFacts?: DomainFactsHandlerOptions;
  cannibalization?: CannibalizationHandlerOptions;
  competitorSemantics?: CrawlHandlerOptions;
  optimizationScore?: OptimizationScoreHandlerOptions;
  copywriting?: CopywritingHandlerOptions;
  integrations?: IntegrationsHandlerOptions;
  psiBulk?: PsiBulkHandlerOptions;
  speller?: SpellerHandlerOptions;
  languageTool?: LanguageToolHandlerOptions;
  aiBotLogs?: AiBotLogsHandlerOptions;
  wordstatCollect?: WordstatCollectOptions;
  embeddingBuild?: EmbeddingBuildOptions;
  llm?: LlmInterpretOptions;
  content?: ContentHandlerOptions;
  contentLifecycle?: ContentLifecycleHandlerOptions;
  contentRelease?: ContentReleaseHandlerOptions;
  growthTools?: GrowthToolsHandlerOptions;
  scheduler?: SchedulerHandlerDeps;
  outbox?: NotificationOutboxHandlerDeps;
  strategyAdvise?: StrategyAdvisorHandlerDeps;
  metatags?: MetatagsHandlerOptions;
  topics?: TopicsHandlerOptions;
  chat?: ChatHandlerOptions;
  mirrors?: MirrorsHandlerOptions;
  subdomains?: SubdomainsHandlerOptions;
  extraAudit?: ExtraAuditOptions;
  semanticSimilarity?: SemanticSimilarityOptions;
  filters?: FiltersHandlerOptions;
  neuro?: NeuroHandlerOptions;
  neuroAggregate?: NeuroAggregateHandlerOptions;
  neuroHealth?: NeuroSessionHealthHandlerOptions;
  parserCanary?: ParserCanaryHandlerOptions;
  monitoring?: MonitoringHandlerOptions;
}

export function buildRegistry(extra: readonly JobHandler[] = [], deps?: RegistryDeps): HandlerRegistry {
  const builtins: JobHandler[] = [createPipelineHandler()];
  if (deps) {
    builtins.push(
      createCrawlHandler(deps.store, deps.crawl),
      createToolRunHandler(deps.store, deps.toolRun),
      createTechChecksHandler(deps.store, deps.techChecks),
      createTextAnalyzerHandler(deps.store, deps.textAnalyzer),
      createLemmaGroupHandler(deps.store, deps.lemmaGroup),
      createListOpsHandler(deps.store),
      createWordstatCollectHandler(deps.store, deps.wordstatCollect),
      createEmbeddingBuildHandler(deps.store, deps.embeddingBuild),
      createGenericImportHandler(deps.store),
      createTopvisorImportHandler(deps.store),
      createSuggestCollectHandler(deps.store),
      createProjectLifecycleHandler(deps.store),
      createSerpHandler(deps.store, deps.serp),
      createCompetitorDiscoveryHandler(deps.store, deps.serp),
      createIndexingHandler(deps.store, {
        ...(deps.serp ? { serp: deps.serp } : {}),
        ...deps.indexing,
      }),
      createDomainFactsHandler(deps.store, {
        ...(deps.serp ? { serp: deps.serp } : {}),
        ...deps.domainFacts,
      }),
      createEvidenceGcHandler(deps.store, deps.evidenceGc),
      createCannibalizationHandler(deps.store, deps.cannibalization),
      createClusterByTopHandler(deps.store, deps.serp),
      createQueryAnalysisHandler(deps.store, deps.serp),
      createCompetitorSemanticsHandler(deps.store, deps.competitorSemantics),
      createOptimizationScoreHandler(deps.store, {
        ...(deps.serp ? { serp: deps.serp } : {}),
        ...deps.optimizationScore,
      }),
      createCopywritingHandler(deps.store, {
        ...(deps.serp ? { serp: deps.serp } : {}),
        ...deps.copywriting,
      }),
      createIntegrationsHandler(deps.store, deps.integrations),
      createPsiBulkHandler(deps.store, deps.psiBulk),
      createSpellerHandler(deps.store, deps.speller),
      createLanguageToolHandler(deps.store, deps.languageTool),
      createAiBotLogsHandler(deps.store, deps.aiBotLogs),
      createLlmInterpretHandler(deps.store, deps.llm),
      createContentHandler(deps.store, deps.content),
      createMetatagsHandler(deps.store, deps.metatags),
      createTopicsHandler(deps.store, deps.topics),
      createChatHandler(deps.store, deps.chat),
      createMirrorsHandler(deps.store, deps.mirrors),
      createSubdomainsHandler(deps.store, deps.subdomains),
      createExtraAuditHandler(deps.store, deps.extraAudit),
      createSemanticSimilarityHandler(deps.store, deps.semanticSimilarity),
      createFiltersHandler(deps.store, deps.filters),
      createNeuroCheckHandler(deps.store, deps.neuro),
      createNeuroAggregateHandler(deps.store, deps.neuroAggregate),
      createNeuroSessionHealthHandler(deps.store, {
        ...(deps.neuro?.transport ? { transport: deps.neuro.transport } : {}),
        ...deps.neuroHealth,
      }),
      createParserCanaryHandler(deps.store, {
        ...(deps.neuro?.transport ? { transport: deps.neuro.transport } : {}),
        ...deps.parserCanary,
      }),
      createMonitoringAggregateHandler(deps.store, deps.monitoring),
      createReportHandler(deps.store),
    );
    if (deps.contentLifecycle) {
      builtins.push(...createContentLifecycleHandlers(deps.store, deps.contentLifecycle));
    }
    if (deps.contentRelease) {
      builtins.push(
        ...createContentReleaseHandlers(deps.contentRelease),
        createPageDriftHandler({ ...deps.contentRelease, store: deps.store }),
      );
    }
    if (deps.growthTools) builtins.push(...createGrowthToolsHandlers(deps.store, deps.growthTools));
    if (deps.scheduler) builtins.push(createSchedulerHandler(deps.scheduler));
    if (deps.outbox) builtins.push(createNotificationOutboxHandler(deps.outbox));
    if (deps.strategyAdvise) builtins.push(createStrategyAdvisorHandler(deps.strategyAdvise));
  }
  return new HandlerRegistry([...extra, ...builtins], createNotImplementedHandler());
}

export * from "./types";
export { createCrawlHandler } from "./crawl";
export type { CrawlHandlerOptions } from "./crawl";
export { createPipelineHandler } from "./pipeline";
export { createReportHandler } from "./report";
export type { ReportHandlerOptions } from "./report";
export { createEvidenceGcHandler, runEvidenceGc, DEFAULT_EVIDENCE_MAX_BYTES } from "./evidence-gc";
export type { EvidenceGcReport, EvidenceGcUsage, EvidenceGcOptions, EvidenceGcInput } from "./evidence-gc";
export { createToolRunHandler } from "./tool-run";
export type { ToolRunHandlerOptions } from "./tool-run";
export {
  runGenerator,
  generateRobots,
  generateSitemap,
  generateJsonLd,
  buildUtmUrl,
  buildSnippetPreview,
  GENERATOR_KINDS,
  GENERATOR_LIMITS,
  UTM_FIELDS,
} from "./generators";
export type {
  GeneratorKind,
  GeneratorReport,
  GeneratorThresholds,
  SnippetPreview,
  RobotsGroupInput,
  SitemapEntry,
} from "./generators";
export { createTechChecksHandler, auditTechChecks, followChain } from "./tech-checks";
export type {
  TechCheckRow,
  TechChecksReport,
  TechChecksSummary,
  TechChecksHandlerOptions,
} from "./tech-checks";
export { createTextAnalyzerHandler, analyzeTextSource, buildCloud, thresholdsFromConfig, pageZones } from "./text-analyzer";
export type { TextAnalyzerReport, TextCorpusReport, TextAnalyzerHandlerOptions } from "./text-analyzer";
export { analyzeZoneRelevance, ZONES, ZONE_RELEVANCE_LIMITS } from "./zone-relevance";
export type { ZoneRelevanceReport, ZoneQueryStats, ZoneName } from "./zone-relevance";
export { createLemmaGroupHandler, preparePhrases, buildLemmaGroupReport } from "./lemma-group";
export type {
  LemmaGroupReport,
  LemmaGroupStats,
  LemmaGroupHandlerOptions,
  PreparedPhrases,
} from "./lemma-group";
export {
  createListOpsHandler,
  computeListOps,
  normalizeEntry,
  writeListOpsResult,
  LIST_OPS_LIMIT,
  LIST_PREVIEW_LIMIT,
} from "./list-ops";
export type {
  ListOpsOperation,
  ListOpsInput,
  ListOpsReport,
  ListOpsStats,
} from "./list-ops";
export {
  auditAiBotAccess,
  evaluateBots,
  llmsTxtCoverage,
  validateLlmsTxt,
} from "./ai-bot-access";
export type {
  AiBotAccessReport,
  BotDecision,
  LlmsTxtCoverage,
  LlmsTxtReport,
} from "./ai-bot-access";
export { auditSeoTags, generateTags, duplicateTags } from "./seo-tags";
export type { SeoTagRow, SeoTagsReport } from "./seo-tags";
export { createNotImplementedHandler } from "./default";
export { createDbDomainStore } from "./store";
export type { DomainStore } from "./store";
export { createDbContentStore } from "./content-store";
export type { ContentStore } from "./content-store";
export { createContentLifecycleHandlers } from "./content-lifecycle";
export type { ContentLifecycleHandlerOptions } from "./content-lifecycle";
export { createContentReleaseHandlers } from "./content-release";
export type { ContentReleaseHandlerOptions } from "./content-release";
export { createGrowthToolsHandlers } from "./growth-tools";
export type { GrowthToolsHandlerOptions, GrowthToolsRepository } from "./growth-tools";
export { createSchedulerHandler, processScheduleTick } from "./scheduler";
export type { SchedulerHandlerDeps, ScheduledOccurrence } from "./scheduler";
export { createNotificationOutboxHandler, processNotificationOutboxTick } from "./notification-outbox";
export type { NotificationOutboxHandlerDeps, NotificationOutboxEvent } from "./notification-outbox";
export { createStrategyAdvisorHandler } from "./strategy-advisor";
export type { StrategyAdvisorHandlerDeps, StrategyAdvisorPort } from "./strategy-advisor";
export { createSerpHandler, SERP_LIMITS } from "./serp";
export type { SerpUnitReport, SerpHandlerOptions, SerpStatus } from "./serp";
export {
  SERP_METRICS_LIMITS,
  SERP_METRICS_INFO,
  analyzeQueryMetrics,
  commercialSignals,
  createSerpMetricsRunner,
  summarizeMetrics,
} from "./serp-metrics";
export type {
  DomainMetricsRow,
  MetricsDeps,
  MetricsMedians,
  QueryMetricsReport,
  SerpMetricsReport,
} from "./serp-metrics";
export {
  DISCOVERY_INFO,
  DISCOVERY_LIMITS,
  aggregateCompetitors,
  classifySiteType,
  createCompetitorDiscoveryHandler,
  jaccard,
  weightForPosition,
} from "./competitors";
export type {
  CompetitorCandidate,
  CompetitorDiscoveryReport,
  DiscoveryAggregate,
  QueryOrganicSnapshot,
  SiteTypeVerdict,
} from "./competitors";
export {
  INDEXING_INFO,
  INDEX_LIMITS,
  checkGscUrl,
  checkViaSerpSite,
  createIndexingHandler,
  isOwnUrl,
  prepareIndexUrls,
} from "./indexing";
export type {
  IndexCheckChannel,
  IndexCheckReport,
  IndexCheckRowReport,
  IndexSubmitReport,
  IndexSubmitRowReport,
  IndexingHandlerOptions,
} from "./indexing";
export {
  DOMAIN_FACT_LIMITS,
  createDomainFactsHandler,
  prepareDomains,
} from "./domain-facts";
export type {
  DomainFactCheck,
  DomainFactRowReport,
  DomainFactsHandlerOptions,
  DomainFactsReport,
} from "./domain-facts";
export {
  CANNIBALIZATION_LIMITS,
  createCannibalizationHandler,
  preferredTargets,
} from "./cannibalization";
export type {
  CannibalizationHandlerOptions,
  CannibalizationReport,
} from "./cannibalization";
export {
  CLUSTER_BY_TOP_LIMITS,
  bestFrequencies,
  createClusterByTopHandler,
} from "./cluster-by-top";
export type { ClusterByTopCluster, ClusterByTopReport } from "./cluster-by-top";
export { QUERY_ANALYSIS_LIMITS, createQueryAnalysisHandler } from "./query-analysis";
export type {
  QueryAnalysisRegionState,
  QueryAnalysisReport,
  QueryAnalysisRow,
} from "./query-analysis";
export {
  COMPETITOR_SEMANTICS_LIMITS,
  competitorStartUrl,
  createCompetitorSemanticsHandler,
} from "./competitor-semantics";
export type {
  CompetitorSemanticsCandidate,
  CompetitorSemanticsReport,
  RelatedQueriesBlock,
} from "./competitor-semantics";
export {
  createOptimizationScoreHandler,
  summarizeOptimizationMedians,
} from "./optimization-score";
export type {
  OptimizationScoreHandlerOptions,
  OptimizationScorePairInput,
  OptimizationScoreReport,
  OptimizationScoreRow,
  OptimizationSerpSummary,
} from "./optimization-score";
export {
  COPYWRITING_LIMITS,
  buildCopywritingDocx,
  createCopywritingHandler,
} from "./copywriting";
export type {
  CopywritingBriefReport,
  CopywritingHandlerOptions,
  CopywritingQueryBrief,
  CopywritingSerpSummary,
} from "./copywriting";
export { createIntegrationsHandler } from "./integrations";
export type { IntegrationsHandlerOptions, IntegrationsReport } from "./integrations";
export { createLlmInterpretHandler, narrativeSchema, LLM_NARRATIVE_MAX_CHARS } from "./llm-interpret";
export type { DiagnosticsNarrative, LlmInterpretOptions, LlmInterpretReport } from "./llm-interpret";
export { createContentHandler } from "./content";
export type { ContentCachePort, ContentHandlerOptions } from "./content";
export { createMetatagsHandler } from "./metatags";
export type { MetatagsCachePort, MetatagsHandlerOptions } from "./metatags";
export { createTopicsHandler } from "./topics";
export type { TopicsCachePort, TopicsHandlerOptions } from "./topics";
export { createChatHandler } from "./chat";
export type { ChatHandlerOptions } from "./chat";
export { refreshSeoScore } from "./score-refresh";
export type { ScoreRefreshResult } from "./score-refresh";
export { buildRunTodo, requireProjectId, todoHostFromUrl, TODO_BUILD_LIMIT } from "./todo-build";
export type { TodoBuildResult } from "./todo-build";
export {
  createMirrorsHandler,
  pickMainMirror,
  groupByContent,
  mirrorFindings,
  MIRROR_LIMITS,
} from "./mirrors";
export type { MirrorsHandlerOptions, MirrorsReport, MirrorVariantRow } from "./mirrors";
export { createSubdomainsHandler, SUBDOMAIN_LIMITS } from "./subdomains";
export type { SubdomainsHandlerOptions, SubdomainsReport } from "./subdomains";
export {
  createExtraAuditHandler,
  createEvidenceHtmlReader,
  EXTRA_AUDIT_LIMITS,
} from "./extra-audit";
export type {
  ExtraAuditOptions,
  ExtraAuditReport,
  ExtraAuditCategoryReport,
} from "./extra-audit";
export { createFiltersHandler, FILTERS_LIMITS } from "./filters-check";
export type {
  FiltersHandlerOptions,
  FiltersReport,
  FiltersCheckEntry,
} from "./filters-check";
export { createNeuroCheckHandler, NEURO_CHECK_LIMITS } from "./neuro-check";
export type {
  NeuroCheckEntry,
  NeuroCheckReport,
  NeuroHandlerOptions,
  NeuroSessionReport,
} from "./neuro-check";
export {
  createNeuroAggregateHandler,
  mskDayBounds,
  NEURO_AGGREGATE_LIMITS,
} from "./neuro-aggregate";
export type {
  NeuroAggregateHandlerOptions,
  NeuroAggregateReport,
  NeuroAggregateSetReport,
} from "./neuro-aggregate";
export {
  createNeuroSessionHealthHandler,
  NEURO_SESSION_HEALTH_LIMITS,
} from "./neuro-session-health";
export type {
  NeuroProbeOutcome,
  NeuroSessionHealthEntry,
  NeuroSessionHealthHandlerOptions,
  NeuroSessionHealthReport,
} from "./neuro-session-health";
export {
  createParserCanaryHandler,
  PARSER_CANARY_LIMITS,
} from "./parser-canary";
export type {
  ParserCanaryEntry,
  ParserCanaryHandlerOptions,
  ParserCanaryReport,
} from "./parser-canary";
export {
  createMonitoringAggregateHandler,
  MONITORING_LIMITS,
  positionLines,
} from "./monitoring-aggregate";
export type {
  MonitoringHandlerOptions,
  MonitoringPositionLine,
  MonitoringSnapshot,
} from "./monitoring-aggregate";
