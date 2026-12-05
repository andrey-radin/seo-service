/**
 * E2E-смоук одиночного tool-инструмента на реальном сайте.
 *
 * Запуск (worker уже работает в service-lane):
 *   pnpm --filter @seo/worker exec tsx scripts/e2e-tool-run.ts \
 *     --tool site_structure --url https://www.postgresql.org/ --limit 50 \
 *     --user <uuid> --workspace <uuid>
 *
 *   pnpm --filter @seo/worker exec tsx scripts/e2e-tool-run.ts \
 *     --tool ai_bot_access --url https://www.postgresql.org/ --llms true \
 *     --user <uuid> --workspace <uuid>
 *
 * Ставит tool_run через enqueueRun, ждёт терминального статуса run и печатает
 * то, что инструмент положил в runs.manifest.
 */
import { readFileSync } from "node:fs";
import { defaultDotEnvPaths, loadRuntimeDotEnv } from "@seo/shared";
import { buildToolUnits } from "@seo/tools";
import { createDb, enqueueRun, getRunJobContext, listKeywordsBySet, listNeuroPrompts } from "@seo/db";

loadRuntimeDotEnv(defaultDotEnvPaths());

const TERMINAL = new Set(["done", "failed", "partial", "cancelled"]);
const TOOLS = new Set([
  "ai_bot_access",
  "site_structure",
  "seo_tags",
  "tech_checks",
  "text_analyzer",
  "zone_relevance",
  "lemma_group",
  "list_ops",
  "generators",
  "serp_position_check",
  "serp_top",
  "serp_metrics",
  "competitors_discovery",
  "index_check",
  "index_submit",
  "bulk_site_analysis",
  "cannibalization",
  "cluster_by_top",
  "query_analysis",
  "competitor_semantics",
  "optimization_score",
  "copywriting_brief",
  "html_editor",
  "mirrors_subdomains",
  "extra_audit_categories",
  "semantic_similarity",
  "yandex_filters",
  "neuro_spot_check",
  "neuro_monitoring",
  "monitoring",
  "seo_tags_by_query",
  "seo_article",
  "geo_materials",
  "seo_metatags",
  "seo_topics",
  "project_chat",
  "content_produce",
  "content_refresh",
  "sitemap_audit",
  "languagetool_check",
  "traffic_sync",
  "full_diagnostics",
]);

function arg(name: string, fallback?: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  if (index >= 0 && process.argv[index + 1]) return process.argv[index + 1];
  const inline = process.argv.find((value) => value.startsWith(`--${name}=`));
  if (inline) return inline.slice(name.length + 3);
  return fallback;
}

function splitArg(name: string): string[] {
  return (arg(name) ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
}

/** Параметры генераторов читаются теми же флагами, что и в остальных инструментах. */
function generatorInput(defaultUrl: string): Record<string, unknown> {
  const kind = arg("gen", "robots") ?? "robots";
  const domain = arg("domain") ?? new URL(defaultUrl).hostname;
  const params =
    kind === "robots"
      ? { allow: splitArg("allow"), disallow: splitArg("disallow"), sitemaps: splitArg("sitemaps") }
      : kind === "sitemap"
        ? { urls: splitArg("urls").length > 0 ? splitArg("urls") : [defaultUrl] }
        : kind === "jsonld"
          ? { type: arg("type", "Organization"), data: JSON.parse(arg("data", "{}") ?? "{}") }
          : kind === "utm"
            ? {
                url: arg("url") ?? defaultUrl,
                source: arg("source", "seo-service"),
                medium: arg("medium", "referral"),
                campaign: arg("campaign", "e2e"),
                ...(arg("content") ? { content: arg("content") } : {}),
                ...(arg("term") ? { term: arg("term") } : {}),
              }
            : {
                title: arg("title", "Проверка превью"),
                description: arg("description", "Описание страницы для превью сниппета"),
                url: arg("url") ?? defaultUrl,
              };

  return { kind, domain, params };
}

function flag(name: string, fallback: boolean): boolean {
  const value = arg(name);
  if (value === undefined) return fallback;
  return value === "true" || value === "1";
}

function serpInput(
  toolId: "serp_position_check" | "serp_top" | "serp_metrics",
  url: string,
): Record<string, unknown> {
  const queries = splitArg("queries");
  const single = arg("query");
  return {
    ...(arg("project") ? { projectId: arg("project") } : {}),
    queries: queries.length > 0 ? queries : [single ?? "seo audit"],
    ...(toolId === "serp_top"
      ? {}
      : { domain: arg("domain") ?? new URL(url).hostname }),
    region: arg("region", "213"),
    device: arg("device", "desktop"),
    engine: arg("engine", "yandex"),
    method: arg("method", "auto"),
    depth: Number(arg("depth", "10")),
  };
}

function competitorInput(): Record<string, unknown> {
  const queries = splitArg("queries");
  return {
    projectId: arg("project") ?? "",
    queries: queries.length > 0 ? queries : ["seo audit"],
    region: arg("region", "213"),
    device: arg("device", "desktop"),
    engine: arg("engine", "yandex"),
    method: arg("method", "auto"),
    depth: Number(arg("depth", "10")),
    seedCrawl: flag("seedCrawl", false),
  };
}

function indexInput(
  toolId: "index_check" | "index_submit",
  url: string,
): Record<string, unknown> {
  const urls = splitArg("urls");
  const list = urls.length > 0 ? urls : [url];
  if (toolId === "index_submit") {
    return {
      projectId: arg("project") ?? "",
      urls: list,
      channel: arg("channel", "indexnow"),
    };
  }
  return {
    projectId: arg("project") ?? "",
    urls: list,
    source: arg("source", "serp_site"),
    method: arg("method", "auto"),
  };
}

function bulkInput(url: string): Record<string, unknown> {
  const domains = splitArg("domains");
  const checks = splitArg("checks");
  return {
    domains: domains.length > 0 ? domains : [url],
    checks: checks.length > 0 ? checks : ["domain_facts", "ssl"],
  };
}

function cannibalizationInput(): Record<string, unknown> {
  const windowDays = Number(arg("window-days", "28"));
  return {
    projectId: arg("project") ?? "",
    ...(arg("keyword-set") === undefined ? {} : { keywordSetId: arg("keyword-set") }),
    windowDays: Number.isFinite(windowDays) ? windowDays : 28,
  };
}

function clusterInput(): Record<string, unknown> {
  return {
    projectId: arg("project") ?? "",
    keywordSetId: arg("keyword-set") ?? "",
    method: arg("cluster-method", "soft") ?? "soft",
    threshold: Number(arg("threshold", "3")),
    region: arg("region", "213"),
    device: arg("device", "desktop"),
    engine: arg("engine", "yandex"),
    serpMethod: arg("method", "auto"),
    depth: Number(arg("depth", "10")),
  };
}

function queryAnalysisInput(): Record<string, unknown> {
  const phrases = arg("phrases");
  return {
    projectId: arg("project") ?? "",
    ...(arg("keyword-set") === undefined ? {} : { keywordSetId: arg("keyword-set") }),
    ...(phrases === undefined
      ? {}
      : {
          phrases: phrases
            .split(",")
            .map((value) => value.trim())
            .filter((value) => value.length > 0),
        }),
    region: arg("region", "213"),
    ...(arg("compare-region") === undefined ? {} : { compareRegion: arg("compare-region") }),
    device: arg("device", "desktop"),
    engine: arg("engine", "yandex"),
    serpMethod: arg("method", "auto"),
  };
}

function competitorSemanticsInput(): Record<string, unknown> {
  const minus = arg("minus");
  return {
    projectId: arg("project") ?? "",
    competitorDomain: arg("domain") ?? "www.postgresql.org",
    limit: Number(arg("limit", "300")),
    region: arg("region", "213"),
    ...(minus === undefined
      ? {}
      : {
          minusWords: minus
            .split(",")
            .map((value) => value.trim())
            .filter((value) => value.length > 0),
        }),
    saveAsSet: flag("save-as-set", false),
  };
}

function optimizationScoreInput(url: string): Record<string, unknown> {
  const query = arg("query", "seo audit") ?? "seo audit";
  const pairs = splitArg("pairs").map((value) => {
    const separator = value.indexOf("|");
    if (separator < 0) return { url: value, query };
    return { url: value.slice(0, separator), query: value.slice(separator + 1) };
  });
  return {
    projectId: arg("project") ?? "",
    pairs: pairs.length > 0 ? pairs : [{ url, query }],
    useSerpMedian: flag("serpMedian", true),
    region: arg("region", "213"),
    device: arg("device", "desktop"),
    engine: arg("engine", "yandex"),
    renderJs: flag("renderJs", false),
  };
}

function copywritingInput(): Record<string, unknown> {
  const queries = splitArg("queries");
  const single = arg("query");
  return {
    projectId: arg("project") ?? "",
    queries: queries.length > 0 ? queries : [single ?? "seo audit"],
    region: arg("region", "213"),
    device: arg("device", "desktop"),
    engine: arg("engine", "yandex"),
    method: arg("method", "auto"),
    topDepth: Number(arg("depth", "10")),
    ...(arg("our-url") ? { ourUrl: arg("our-url") } : {}),
  };
}

function htmlEditorInput(url: string): Record<string, unknown> {
  const fromFile = arg("html-file");
  const html = fromFile ? readFileSync(fromFile, "utf8") : arg("html");
  const text = arg("text");
  return {
    ...(arg("project") ? { projectId: arg("project") } : {}),
    url: arg("url") ?? url,
    ...(html ? { html } : {}),
    ...(text ? { text } : {}),
  };
}

function mirrorsSubdomainsInput(url: string): Record<string, unknown> {
  return {
    domain: arg("domain") ?? new URL(url).hostname,
    checkMirrors: flag("mirrors", true),
    checkSubdomains: flag("subdomains", true),
    checkIndex: flag("index", false),
    maxSubdomains: Number(arg("max-subdomains", "100")),
  };
}

function extraAuditInput(): Record<string, unknown> {
  const categories = splitArg("categories");
  return {
    projectId: arg("project") ?? "",
    runId: arg("run") ?? "",
    ...(categories.length > 0 ? { categories } : {}),
  };
}

function semanticSimilarityInput(): Record<string, unknown> {
  const threshold = arg("threshold");
  return {
    projectId: arg("project") ?? "",
    ...(arg("run") ? { runId: arg("run") } : {}),
    ...(threshold ? { threshold: Number(threshold) } : {}),
  };
}

function yandexFiltersInput(): Record<string, unknown> {
  const urls = splitArg("urls");
  return {
    projectId: arg("project") ?? "",
    periodDays: Number(arg("period-days", "28")),
    ...(urls.length > 0 ? { urls } : {}),
  };
}

function neuroSpotCheckInput(): Record<string, unknown> {
  const prompts = splitArg("prompts");
  const engines = splitArg("engines");
  const promptSetId = arg("prompt-set");
  return {
    projectId: arg("project") ?? "",
    engines: engines.length > 0 ? engines : ["yandex"],
    ...(prompts.length > 0 ? { prompts } : {}),
    ...(promptSetId ? { promptSetId } : {}),
    region: arg("region", "213"),
    language: arg("lang", "ru"),
    repeats: Number(arg("repeats", "1")),
  };
}

function neuroMonitoringInput(): Record<string, unknown> {
  const engines = splitArg("engines");
  const promptSetId = arg("prompt-set");
  if (!promptSetId) {
    throw new Error("--tool neuro_monitoring требует --prompt-set <uuid> (§13.4)");
  }
  return {
    projectId: arg("project") ?? "",
    promptSetId,
    promptCount: Number(arg("prompt-count", "10")),
    engines: engines.length > 0 ? engines : ["yandex"],
    schedule: arg("schedule", "weekly"),
    region: arg("region", "213"),
    repeats: Number(arg("repeats", "1")),
  };
}

function monitoringInput(): Record<string, unknown> {
  return {
    projectId: arg("project") ?? "",
    schedule: arg("schedule", "weekly"),
    periodDays: Number(arg("period", "28")),
    region: arg("region", "213"),
    device: arg("device", "desktop"),
    engine: arg("engine", "yandex"),
    method: arg("method", "auto"),
    keywordCount: Number(arg("keyword-count", "0")),
  };
}

function seoTagsByQueryInput(): Record<string, unknown> {
  const queries = splitArg("queries");
  if (queries.length === 0) {
    throw new Error("--tool seo_tags_by_query требует --queries \"фраза1,фраза2\" (§12.5)");
  }
  return {
    projectId: arg("project") ?? "",
    queries,
    region: arg("region", "213"),
    device: arg("device", "desktop"),
    engine: arg("engine", "yandex"),
    method: arg("method", "auto"),
    depth: Number(arg("depth", "10")),
  };
}

function contentInput(toolId: "seo_article" | "geo_materials"): Record<string, unknown> {
  const topic = arg("topic");
  if (!topic) {
    throw new Error(`--tool ${toolId} требует --topic "тема материала" (F-T3-03)`);
  }
  const semanticCore = splitArg("semantic-core");
  const engines = splitArg("engines");
  const seedPrompts = splitArg("prompts");
  return {
    projectId: arg("project") ?? "",
    brand: arg("brand", "Example"),
    topic,
    region: arg("region", "213"),
    semanticCore,
    useWordstat: flag("wordstat", false),
    ...(toolId === "seo_article"
      ? {
          articleType: arg("article-type", "informational"),
          wordCount: Number(arg("word-count", "3000")),
          ...(arg("tone") ? { tone: arg("tone") } : {}),
        }
      : {
          count: Number(arg("count", "10")),
          engines: engines.length > 0 ? engines : ["chatgpt", "perplexity"],
          seedPrompts,
        }),
  };
}

/**
 * `--pages "url1|q1,q2|title|description;url2|q3"` — страницы для метатегов.
 * Без `--pages` берётся одна страница из `--url` и кластер `--queries`.
 */
function metatagsInput(url: string): Record<string, unknown> {
  const pagesArg = arg("pages");
  const pages = pagesArg
    ? pagesArg
        .split(";")
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0)
        .map((entry) => {
          const [pageUrl, queriesRaw, title, description] = entry.split("|");
          return {
            url: (pageUrl ?? "").trim(),
            title: title?.trim() ? title.trim() : null,
            description: description?.trim() ? description.trim() : null,
            queries: (queriesRaw ?? "")
              .split(",")
              .map((value) => value.trim())
              .filter((value) => value.length > 0),
          };
        })
    : [
        {
          url,
          title: arg("title") ?? null,
          description: arg("description") ?? null,
          queries: splitArg("queries").length > 0 ? splitArg("queries") : ["seo audit"],
        },
      ];
  return {
    projectId: arg("project") ?? "",
    brand: arg("brand", "Example"),
    region: arg("region", "213"),
    useWordstat: flag("wordstat", false),
    pages,
    ...(arg("tone") ? { tone: arg("tone") } : {}),
  };
}

function topicsInput(): Record<string, unknown> {
  const topic = arg("topic");
  if (!topic) {
    throw new Error('--tool seo_topics требует --topic "ниша/тема сайта" (F-T3-03)');
  }
  return {
    projectId: arg("project") ?? "",
    brand: arg("brand", "Example"),
    topic,
    region: arg("region", "213"),
    count: Number(arg("count", "10")),
    semanticCore: splitArg("semantic-core"),
    useWordstat: flag("wordstat", false),
    excludedTopics: splitArg("excluded-topics"),
    competitorTopics: splitArg("competitor-topics"),
  };
}

function chatInput(): Record<string, unknown> {
  const question = arg("question");
  if (!question) {
    throw new Error('--tool project_chat требует --question "вопрос по данным проекта" (F-T3-04)');
  }
  return {
    projectId: arg("project") ?? "",
    question,
    topK: Number(arg("top-k", "12")),
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main(): Promise<void> {
  const toolId = arg("tool", "site_structure") ?? "site_structure";
  if (!TOOLS.has(toolId)) {
    throw new Error(`--tool должен быть одним из: ${[...TOOLS].join(", ")}`);
  }

  const url = arg("url") ?? "https://example.com/";
  const userId = arg("user") ?? process.env.E2E_USER_ID;
  const workspaceId = arg("workspace") ?? process.env.E2E_WORKSPACE_ID;
  const timeoutSec = Number(arg("timeout", "180"));

  if (!userId || !workspaceId) {
    throw new Error("нужны --user <uuid> и --workspace <uuid> (или E2E_USER_ID/E2E_WORKSPACE_ID)");
  }

  const fileInput = arg("input-file")
    ? (JSON.parse(readFileSync(arg("input-file")!, "utf8")) as Record<string, unknown>)
    : null;

  const input =
    fileInput !== null
      ? fileInput
      : toolId === "site_structure"
      ? {
          url,
          limit: Number(arg("limit", "5000")),
          scope: arg("scope", "domain"),
          includeSubdomains: flag("subdomains", false),
          ...(arg("folder") ? { folderPath: arg("folder") } : {}),
        }
      : toolId === "seo_tags"
        ? {
            urls: (arg("urls") ?? url)
              .split(",")
              .map((value) => value.trim())
              .filter((value) => value.length > 0),
            generate: flag("generate", false),
            ...(arg("template") ? { template: arg("template") } : {}),
          }
        : toolId === "tech_checks"
          ? {
              urls: (arg("urls") ?? url)
                .split(",")
                .map((value) => value.trim())
                .filter((value) => value.length > 0),
              followRedirects: flag("redirects", true),
              checkSsl: flag("ssl", true),
              checkHeaders: flag("headers", true),
            }
          : toolId === "text_analyzer"
            ? {
                ...(arg("text") ? { text: arg("text") } : { url }),
                shingleSize: Number(arg("shingle", "3")),
                compareWithCrawl: flag("compare", false),
                dropStopwords: flag("dropStopwords", false),
              }
            : toolId === "zone_relevance"
              ? {
                  url,
                  queries: (arg("queries") ?? "")
                    .split(",")
                    .map((value) => value.trim())
                    .filter((value) => value.length > 0),
                  useSerpMedian: flag("serpMedian", false),
                }
              : toolId === "lemma_group"
                ? {
                    ...(arg("project") ? { projectId: arg("project") } : {}),
                    phrases: (arg("phrases") ?? "")
                      .split(",")
                      .map((value) => value.trim())
                      .filter((value) => value.length > 0),
                    method: arg("method", "lemma"),
                    minusWords: (arg("minus") ?? "")
                      .split(",")
                      .map((value) => value.trim())
                      .filter((value) => value.length > 0),
                    saveAsSet: flag("save", true),
                  }
                : toolId === "list_ops"
                  ? {
                      operation: arg("op", "dedupe") ?? "dedupe",
                      left: splitArg("left"),
                      ...(arg("right") === undefined ? {} : { right: splitArg("right") }),
                      lemmatize: flag("lemmatize", false),
                      caseSensitive: flag("case", false),
                      psl: flag("psl", false),
                      trim: flag("trim", true),
                    }
                  : toolId === "generators"
                  ? generatorInput(url)
                  : toolId === "competitors_discovery"
                    ? competitorInput()
                    : toolId === "index_check" || toolId === "index_submit"
                      ? indexInput(toolId, url)
                      : toolId === "bulk_site_analysis"
                        ? bulkInput(url)
                        : toolId === "cannibalization"
                          ? cannibalizationInput()
                          : toolId === "cluster_by_top"
                            ? clusterInput()
                            : toolId === "query_analysis"
                              ? queryAnalysisInput()
                              : toolId === "competitor_semantics"
                                ? competitorSemanticsInput()
                                : toolId === "optimization_score"
                                  ? optimizationScoreInput(url)
                                  : toolId === "copywriting_brief"
                                    ? copywritingInput()
                                    : toolId === "html_editor"
                                      ? htmlEditorInput(url)
                                      : toolId === "mirrors_subdomains"
                                        ? mirrorsSubdomainsInput(url)
                                        : toolId === "extra_audit_categories"
                                          ? extraAuditInput()
                                          : toolId === "semantic_similarity"
                                            ? semanticSimilarityInput()
                                          : toolId === "yandex_filters"
                                            ? yandexFiltersInput()
                                            : toolId === "neuro_spot_check"
                                              ? neuroSpotCheckInput()
                                              : toolId === "neuro_monitoring"
                                                ? neuroMonitoringInput()
                                                : toolId === "monitoring"
                                                  ? monitoringInput()
                                                  : toolId === "seo_tags_by_query"
                                                    ? seoTagsByQueryInput()
                                                    : toolId === "project_chat"
                                                    ? chatInput()
                                                    : toolId === "seo_metatags"
                                                      ? metatagsInput(url)
                                                      : toolId === "seo_topics"
                                                        ? topicsInput()
                                                        : toolId === "seo_article" ||
                                                        toolId === "geo_materials"
                                                      ? contentInput(toolId)
                                                    : toolId === "serp_position_check" ||
                      toolId === "serp_top" ||
                      toolId === "serp_metrics"
                    ? serpInput(toolId, url)
                    : {
                        url,
                        checkLlmsTxt: flag("llms", true),
                        fetchWithBotUa: flag("probe", false),
                      };

  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL не задан (.env)");
  const handle = createDb(databaseUrl);
  const db = handle.db;

  const methodArg = arg("method");
  const runMethod =
    methodArg === "cloud" || methodArg === "browser" || methodArg === "auto"
      ? methodArg
      : undefined;

  try {
    // F-T2-08/F-T2-09: смета по числу фраз набора — набор разрешается до постановки.
    const keywordSetId = arg("keyword-set");
    const needsSetSize =
      keywordSetId !== undefined &&
      arg("project") !== undefined &&
      (toolId === "cluster_by_top" ||
        (toolId === "query_analysis" && arg("phrases") === undefined));
    const keywordSetSize = needsSetSize
      ? (await handle.withWorkspace(workspaceId, () => listKeywordsBySet(db, keywordSetId!, arg("project")!, 1_001))).length
      : undefined;

    // F-T2-18: смета по числу промптов набора — набор разрешается до постановки.
    const promptSetId = arg("prompt-set");
    const promptSetSize =
      toolId === "neuro_spot_check" &&
      promptSetId !== undefined &&
      splitArg("prompts").length === 0
        ? (await handle.withWorkspace(workspaceId, () => listNeuroPrompts(db, promptSetId, 20))).length
        : undefined;

    const plan = buildToolUnits(toolId, input, {
      projectId: arg("project") ?? null,
      region: "213",
      device: "desktop",
      ...(keywordSetSize === undefined ? {} : { keywordSetSize }),
      ...(promptSetSize === undefined ? {} : { promptSetSize }),
    });

    const { enqueued, run, status } = await handle.withWorkspace(workspaceId, async () => {
      const enqueued = await enqueueRun(
        db,
        { userId, workspaceId, role: "admin" },
        {
          kind: "tool",
          toolId,
          ...(arg("project") ? { projectId: arg("project") } : {}),
          initiatedBy: userId,
          manifest: { inputParams: input },
          units: plan.units,
          ...(runMethod ? { method: runMethod } : {}),
        },
        {
          dailyCreditLimit: 10_000,
          cloudSearchAvailable: false,
          adminCreditOverride: true,
        },
      );

      process.stdout.write(
        `${JSON.stringify({ stage: "enqueued", toolId, runId: enqueued.runId, units: enqueued.unitCount })}\n`,
      );

      const deadline = Date.now() + timeoutSec * 1000;
      let status = "queued";
      while (Date.now() < deadline) {
        const current = await getRunJobContext(db, enqueued.runId);
        status = current?.status ?? "missing";
        if (TERMINAL.has(status)) break;
        await sleep(2000);
      }

      return { enqueued, run: await getRunJobContext(db, enqueued.runId), status };
    });
    const manifest = run?.manifest ?? {};
    const structure = manifest.siteStructure as
      | { origin: string | null; urlCount: number; folderCount: number; maxDepth: number }
      | undefined;
    const tags = manifest.seoTags as
      | {
          urlCount: number;
          checked: number;
          failed: number;
          findingsCount: number;
          rows: Array<{ url: string; status: number | null; title: string | null; titlePx: number | null; issues: string[] }>;
          duplicates: { titles: Array<{ count: number }>; descriptions: Array<{ count: number }> };
          generation: { rows: Array<{ title: string; issues: string[] }>; note: string | null };
        }
      | undefined;
    const tech = manifest.techChecks as
      | {
          urlCount: number;
          checked: number;
          failed: number;
          options: { followRedirects: boolean; checkSsl: boolean; checkHeaders: boolean };
          summary: {
            statusOk: number;
            statusError: number;
            https: number;
            http: number;
            redirectsTotal: number;
            tlsIssues: number;
            slow: number;
            missingHeaders: Record<string, number>;
            averageTtfbMs: number | null;
            maxTtfbMs: number | null;
          };
          rows: Array<{
            url: string;
            finalUrl: string | null;
            status: number | null;
            ok: boolean;
            ttfbMs: number | null;
            redirectCount: number;
            tls: { daysRemaining: number | null; protocol: string | null; issues: string[] } | null;
            securityHeaders: Array<{ name: string; present: boolean }> | null;
            issues: string[];
            error: string | null;
          }>;
        }
      | undefined;
    const textAnalysis = manifest.textAnalysis as
      | {
          mode: "url" | "text";
          source: { url: string; finalUrl: string | null; status: number | null } | null;
          shingleSize: number;
          dropStopwords: boolean;
          thresholds: Record<string, number>;
          flags: Record<string, boolean>;
          metrics: {
            words: number;
            sentences: number;
            charsWithSpaces: number;
            charsWithoutSpaces: number;
            uniqueLemmas: number;
            classicNausea: number;
            academicNausea: number;
            wateriness: number;
            spamminess: number;
            internalUniqueness: number;
          };
          cloud: Array<{ lemma: string; count: number; share: number }>;
          corpus: {
            documents: number;
            jaccardVsCorpus: number;
            maxJaccardVsDocument: number;
            closestUrl: string | null;
            note: string | null;
          } | null;
          notes: string[];
        }
      | undefined;
    const zoneRelevance = manifest.zoneRelevance as
      | {
          mode: string;
          source: { url: string; finalUrl: string; status: number };
          zones: Record<string, { chars: number; lemmas: number }>;
          queries: Array<{
            lemmas: string[];
            coverage: Record<string, number>;
            occurrences: Record<string, number>;
            densityPct: Record<string, number>;
            topZone: string | null;
            titleRepeats: string[];
            h1Repeats: string[];
            densityHigh: boolean;
          }>;
          page: { metrics: { words: number; wateriness: number; classicNausea: number }; flags: Record<string, boolean> };
          thresholds: Record<string, number>;
          notes: string[];
        }
      | undefined;
    const lemmaGroup = manifest.lemmaGroup as
      | {
          method: "lemma" | "mask";
          stats: {
            totalPhrases: number;
            uniquePhrases: number;
            duplicates: number;
            excluded: number;
            clustered: number;
            unclustered: number;
            clusterCount: number;
            largestCluster: number;
          };
          clusters: Array<{ mask: string; leaderPhrase: string; phrases: string[] }>;
          unclustered: string[];
          excludedByMinus: string[];
          save: {
            requested: boolean;
            saved: boolean;
            setId: string | null;
            inserted: number;
            reason: string | null;
          };
          notes: string[];
        }
      | undefined;
    const generator = manifest.generators as
      | {
          kind: string;
          domain: string;
          output: string | null;
          preview: {
            title: string;
            description: string;
            url: string;
            titlePx: number;
            titleMaxPx: number;
            descriptionPx: number;
            descriptionMaxPx: number;
            titleTruncated: boolean;
            descriptionTruncated: boolean;
            titleTooLong: boolean;
            descriptionTooLong: boolean;
            breadcrumbs: Array<{ name: string; url: string | null }>;
          } | null;
          notes: string[];
          warnings: string[];
        }
      | undefined;

    process.stdout.write(
      `${JSON.stringify(
        {
          stage: "finished",
          toolId,
          runId: enqueued.runId,
          status,
          aiBotAccess: manifest.aiBotAccess ?? null,
          siteStructure: structure
            ? {
                origin: structure.origin,
                urlCount: structure.urlCount,
                folderCount: structure.folderCount,
                maxDepth: structure.maxDepth,
              }
            : null,
          seoTags: tags
            ? {
                urlCount: tags.urlCount,
                checked: tags.checked,
                failed: tags.failed,
                findingsCount: tags.findingsCount,
                duplicateTitles: tags.duplicates.titles.length,
                duplicateDescriptions: tags.duplicates.descriptions.length,
                generated: tags.generation.rows.length,
                generationNote: tags.generation.note,
                rows: tags.rows,
              }
            : null,
          techChecks: tech
            ? {
                urlCount: tech.urlCount,
                checked: tech.checked,
                failed: tech.failed,
                options: tech.options,
                summary: tech.summary,
                rows: tech.rows,
              }
            : null,
          textAnalysis: textAnalysis
            ? {
                mode: textAnalysis.mode,
                source: textAnalysis.source,
                shingleSize: textAnalysis.shingleSize,
                dropStopwords: textAnalysis.dropStopwords,
                thresholds: textAnalysis.thresholds,
                flags: textAnalysis.flags,
                metrics: textAnalysis.metrics,
                cloud: textAnalysis.cloud.slice(0, 15),
                corpus: textAnalysis.corpus,
                notes: textAnalysis.notes,
              }
            : null,
          zoneRelevance: zoneRelevance
            ? {
                mode: zoneRelevance.mode,
                source: zoneRelevance.source,
                zones: zoneRelevance.zones,
                queries: zoneRelevance.queries,
                page: zoneRelevance.page,
                thresholds: zoneRelevance.thresholds,
                notes: zoneRelevance.notes,
              }
            : null,
          lemmaGroup: lemmaGroup
            ? {
                method: lemmaGroup.method,
                stats: lemmaGroup.stats,
                clusters: lemmaGroup.clusters,
                unclustered: lemmaGroup.unclustered,
                excludedByMinus: lemmaGroup.excludedByMinus,
                save: lemmaGroup.save,
                notes: lemmaGroup.notes,
              }
            : null,
          generators: generator
            ? {
                kind: generator.kind,
                domain: generator.domain,
                output: generator.output,
                preview: generator.preview,
                notes: generator.notes,
                warnings: generator.warnings,
              }
            : null,
          listOps: manifest.listOps ?? null,
          serp: manifest.serp ?? null,
          serpMetrics: manifest.serpMetrics ?? null,
          competitors: manifest.competitors ?? null,
          indexCheck: manifest.indexCheck ?? null,
          indexSubmit: manifest.indexSubmit ?? null,
          domainFacts: manifest.domainFacts ?? null,
          cannibalization: manifest.cannibalization ?? null,
          clusterByTop: manifest.clusterByTop ?? null,
          queryAnalysis: manifest.queryAnalysis ?? null,
          competitorSemantics: manifest.competitorSemantics ?? null,
          optimizationScore: manifest.optimizationScore ?? null,
          copywritingBrief: manifest.copywritingBrief ?? null,
          htmlEditor: manifest.htmlEditor ?? null,
          mirrors: manifest.mirrors ?? null,
          subdomains: manifest.subdomains ?? null,
          extraAudit: manifest.extraAudit ?? null,
          filters: manifest.filters ?? null,
          neuroCheck: manifest.neuroChecks ?? manifest.neuroCheck ?? null,
          neuroMetrics: manifest.neuroMetrics ?? null,
          monitoring: manifest.monitoring ?? null,
          content: manifest.content ?? null,
          chat: manifest.chat ?? null,
          metatags: manifest.metatags ?? null,
          topics: manifest.topics ?? null,
        },
        null,
        2,
      )}\n`,
    );

    const expect = arg("expect", "done");
    if (status !== expect) {
      throw new Error(`run завершился со статусом ${status}, ожидался ${expect}`);
    }
    // Ожидаемый отказ — проверяем только код ошибки, манифест может быть пуст.
    if (expect !== "done") return;
    if (toolId === "ai_bot_access" && !manifest.aiBotAccess) {
      throw new Error("manifest.aiBotAccess пуст");
    }
    if (toolId === "site_structure" && !structure) {
      throw new Error("manifest.siteStructure пуст");
    }
    if (toolId === "seo_tags" && !tags) {
      throw new Error("manifest.seoTags пуст");
    }
    if (toolId === "tech_checks" && !tech) {
      throw new Error("manifest.techChecks пуст");
    }
    if (toolId === "text_analyzer" && !textAnalysis) {
      throw new Error("manifest.textAnalysis пуст");
    }
    if (toolId === "zone_relevance" && !zoneRelevance) {
      throw new Error("manifest.zoneRelevance пуст");
    }
    if (toolId === "lemma_group" && !lemmaGroup) {
      throw new Error("manifest.lemmaGroup пуст");
    }
    if (toolId === "generators" && !generator) {
      throw new Error("manifest.generators пуст");
    }
    if ((toolId === "serp_position_check" || toolId === "serp_top") && !Array.isArray(manifest.serp)) {
      throw new Error("manifest.serp пуст");
    }
    if (toolId === "serp_metrics" && !manifest.serpMetrics) {
      throw new Error("manifest.serpMetrics пуст");
    }
    if (toolId === "competitors_discovery" && !manifest.competitors) {
      throw new Error("manifest.competitors пуст");
    }
    if (toolId === "index_check" && !manifest.indexCheck) {
      throw new Error("manifest.indexCheck пуст");
    }
    if (toolId === "index_submit" && !manifest.indexSubmit) {
      throw new Error("manifest.indexSubmit пуст");
    }
    if (toolId === "bulk_site_analysis" && !manifest.domainFacts) {
      throw new Error("manifest.domainFacts пуст");
    }
    if (toolId === "cannibalization" && !manifest.cannibalization) {
      throw new Error("manifest.cannibalization пуст");
    }
    if (toolId === "cluster_by_top" && !manifest.clusterByTop) {
      throw new Error("manifest.clusterByTop пуст");
    }
    if (toolId === "query_analysis" && !manifest.queryAnalysis) {
      throw new Error("manifest.queryAnalysis пуст");
    }
    if (toolId === "competitor_semantics" && !manifest.competitorSemantics) {
      throw new Error("manifest.competitorSemantics пуст");
    }
    if (toolId === "optimization_score" && !manifest.optimizationScore) {
      throw new Error("manifest.optimizationScore пуст");
    }
    if (toolId === "copywriting_brief" && !manifest.copywritingBrief) {
      throw new Error("manifest.copywritingBrief пуст");
    }
    if (toolId === "html_editor" && !manifest.htmlEditor) {
      throw new Error("manifest.htmlEditor пуст");
    }
    if (toolId === "mirrors_subdomains") {
      const requested = input as { checkMirrors?: boolean; checkSubdomains?: boolean };
      if (requested.checkMirrors !== false && !manifest.mirrors) {
        throw new Error("manifest.mirrors пуст");
      }
      if (requested.checkSubdomains !== false && !manifest.subdomains) {
        throw new Error("manifest.subdomains пуст");
      }
    }
    if (toolId === "extra_audit_categories" && !manifest.extraAudit) {
      throw new Error("manifest.extraAudit пуст");
    }
    if (toolId === "yandex_filters" && !manifest.filters) {
      throw new Error("manifest.filters пуст");
    }
    if (
      toolId === "neuro_spot_check" &&
      !manifest.neuroCheck &&
      !Array.isArray(manifest.neuroChecks)
    ) {
      throw new Error("manifest.neuroChecks пуст");
    }
    if (toolId === "neuro_monitoring" && !manifest.neuroMetrics) {
      throw new Error("manifest.neuroMetrics пуст");
    }
    if (toolId === "monitoring" && !manifest.monitoring) {
      throw new Error("manifest.monitoring пуст");
    }
    if (toolId === "seo_tags_by_query" && !manifest.seoTags) {
      throw new Error("manifest.seoTags пуст");
    }
    if (toolId === "project_chat" && !manifest.chat) {
      throw new Error("manifest.chat пуст");
    }
    if (toolId === "seo_metatags" && !manifest.metatags) {
      throw new Error("manifest.metatags пуст");
    }
    if (toolId === "seo_topics" && !manifest.topics) {
      throw new Error("manifest.topics пуст");
    }
  } finally {
    await handle.close();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(
    `e2e failed: ${error instanceof Error ? error.stack ?? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
});
