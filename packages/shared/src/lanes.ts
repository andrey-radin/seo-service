import type { CollectionMethod, JobKind, Lane } from "./contracts/common";

/**
 * Lane-маршрутизация (ТЗ §6): любой Playwright — только browser-lane.
 * `auto` НЕ резолвится здесь: метод фиксируется один раз при постановке run (§28.38).
 */

export interface LaneContext {
  /** Уже разрешённый метод (cloud|browser) либо undefined для kind без метода. */
  method?: "cloud" | "browser";
  renderJs?: boolean;
  /** index_check: источник проверки. */
  indexCheckSource?: "gsc_inspection" | "webmaster" | "serp_site";
  /** wordstat_collect: фактический источник. */
  wordstatSource?: "cloud" | "agent";
  /** iks_fetch: http|browser. */
  iksTransport?: "http" | "browser";
}

const ALWAYS_SERVICE: ReadonlySet<JobKind> = new Set<JobKind>([
  "suggest_collect",
  "index_submit",
  "domain_fact_check",
  "mirrors_check",
  "subdomains_enum",
  "extra_audit",
  "semantic_similarity",
  "llm_interpret",
  "content_generate",
  "content_plan",
  "content_brief",
  "content_draft",
  "content_edit",
  "content_fact_check",
  "content_gate",
  "content_publish",
  "content_verify",
  "content_rollback",
  "page_drift_check",
  "content_refresh",
  "near_duplicate_audit",
  "image_cover",
  "image_render",
  "growth_advice",
  "strategy_advise",
  "schedule_tick",
  "notification_deliver",
  "meta_tag_edit",
  "topics_generate",
  "project_chat",
  "report_render",
  "topvisor_import",
  "generic_import",
  "list_ops",
  "lemma",
  "cluster_by_top",
  "query_analysis",
  "filters_check",
  "cannibalization",
  "linking_recs",
  "integration_sync",
  "psi_bulk",
  "speller_check",
  "languagetool_check",
  "ai_bot_logs",
  "token_refresh",
  "evidence_gc",
  "catalog_sync",
  "psl_sync",
  "embedding_build",
  "project_export",
  "project_delete",
  "neuro_aggregate",
  "monitoring_aggregate",
  "pipeline_orchestrator",
  "site_structure",
  "competitor_semantics",
]);

const ALWAYS_BROWSER: ReadonlySet<JobKind> = new Set<JobKind>([
  "neuro_check",
  "neuro_session_health",
  "fanout_probe",
]);

export class LaneResolutionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LaneResolutionError";
  }
}

function requireMethod(kind: JobKind, ctx: LaneContext): "cloud" | "browser" {
  if (ctx.method === "cloud" || ctx.method === "browser") {
    return ctx.method;
  }
  throw new LaneResolutionError(
    `kind=${kind} requires a resolved method (cloud|browser); "auto" must be resolved at run enqueue`,
  );
}

export function resolveLane(kind: JobKind, ctx: LaneContext = {}): Lane {
  if (ALWAYS_BROWSER.has(kind)) return "browser";
  if (ALWAYS_SERVICE.has(kind)) return "service";

  switch (kind) {
    case "crawl":
      return ctx.renderJs ? "browser" : "service";

    case "wordstat_collect":
      return ctx.wordstatSource === "agent" ? "browser" : "service";

    case "serp_collect":
    case "serp_position_check":
      return requireMethod(kind, ctx) === "cloud" ? "service" : "browser";

    case "index_check": {
      const source = ctx.indexCheckSource ?? "webmaster";
      if (source === "serp_site") return requireMethod(kind, ctx) === "cloud" ? "service" : "browser";
      return "service";
    }

    case "iks_fetch":
      return ctx.iksTransport === "browser" ? "browser" : "service";

    // Canary поднимает живые нейро-профили: это Playwright, значит browser-lane.
    case "parser_canary":
      return "browser";

    case "text_analysis":
    case "optimization_score":
    case "tool_run":
    case "checks":
      return ctx.renderJs ? "browser" : "service";

    case "tz_copywriting":
      // Пошаговый kind: шаг SERP идёт по method, краул — по render. Единичный unit
      // получает параметры шага в payload, оркестратор ставит их отдельными джобами.
      return ctx.renderJs || ctx.method === "browser" ? "browser" : "service";

    case "competitor_discovery":
      return ctx.method === "browser" ? "browser" : "service";

    default:
      throw new LaneResolutionError(`No lane rule for kind=${String(kind)}`);
  }
}

/** Резолв auto при постановке run (один раз). §6, §28.38. */
export interface ResolveMethodInput {
  method: CollectionMethod;
  engine: "yandex" | "google";
  hasCloudKey: boolean;
  cloudBudgetAvailable: boolean;
  browserAvailable: boolean;
}

export type ResolveMethodResult =
  | { method: "cloud" | "browser"; degraded: null }
  | { method: "browser"; degraded: "cloud_budget" | "cloud_key_missing" }
  | { method: null; reason: "no_method_available" };

export function resolveMethodAtEnqueue(input: ResolveMethodInput): ResolveMethodResult {
  if (!input.browserAvailable && (input.method === "browser" || input.engine === "google")) {
    return { method: null, reason: "no_method_available" };
  }
  if (input.method === "browser") {
    return { method: "browser", degraded: null };
  }
  if (input.engine === "google") {
    // Google — только браузер (§11.1), даже при запрошенном cloud.
    return input.method === "cloud"
      ? { method: "browser", degraded: "cloud_key_missing" }
      : { method: "browser", degraded: null };
  }
  if (input.method === "cloud") {
    return { method: "cloud", degraded: null };
  }

  // auto
  if (input.hasCloudKey && input.cloudBudgetAvailable) {
    return { method: "cloud", degraded: null };
  }
  if (input.browserAvailable) {
    return {
      method: "browser",
      degraded: input.hasCloudKey ? "cloud_budget" : "cloud_key_missing",
    };
  }
  return { method: null, reason: "no_method_available" };
}

/** Инвариант безопасности: Playwright запрещён в service-lane (§28.28). */
export function assertNoBrowserInServiceLane(lane: Lane, usesPlaywright: boolean): void {
  if (lane === "service" && usesPlaywright) {
    throw new LaneResolutionError("Playwright usage is forbidden in service lane");
  }
}
