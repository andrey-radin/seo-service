import { and, eq } from "drizzle-orm";
import type { AcceptanceKind, JobKind } from "@seo/shared";
import type { Database } from "../client";
import { acceptances } from "../schema/index";

/**
 * Acceptances (§8, §25): единая точка контроля в enqueueRun/enqueueUnit.
 * Без acceptance соответствующие флаги (serp/neuro) выключены.
 */

export const ACCEPTANCE_VERSION = "1.0";

export class AcceptanceRequiredError extends Error {
  readonly kinds: AcceptanceKind[];

  constructor(kinds: AcceptanceKind[]) {
    super(`Требуется принятие рисков: ${kinds.join(", ")}`);
    this.name = "AcceptanceRequiredError";
    this.kinds = kinds;
  }
}

/**
 * Минимум, который нужен для вывода согласий: kind юнита и уже известный
 * источник Wordstat. Так одна и та же функция работает и для `enqueueRun`
 * (`UnitSpecInput`), и для `enqueueUnit` (параметры оркестратора).
 */
export interface AcceptanceUnit {
  kind: JobKind;
  wordstatSource?: "cloud" | "agent";
}

export interface AcceptanceScope {
  kind: "audit" | "tool" | "pipeline" | "import" | "neuro";
  units: readonly AcceptanceUnit[];
  /** Метод сбора, уже разрешённый. */
  method?: "cloud" | "browser";
  /** Нейро-сессия workspace требует отдельного согласия. */
  neuroSessionScope?: "project" | "workspace";
}

const SERP_BROWSER_KINDS = new Set(["serp_collect", "serp_position_check"]);

/** Все kind-и, которые отправляют данные проекта во внешнюю LLM (§25). */
const LLM_KINDS = new Set([
  "llm_interpret",
  "content_generate",
  "meta_tag_edit",
  "topics_generate",
  "project_chat",
]);

export function requiredAcceptances(scope: AcceptanceScope): AcceptanceKind[] {
  const required = new Set<AcceptanceKind>();
  const kinds = new Set(scope.units.map((unit) => unit.kind));

  const usesBrowserSerp =
    [...kinds].some((kind) => SERP_BROWSER_KINDS.has(kind)) && scope.method !== "cloud";
  if (usesBrowserSerp) {
    required.add("serp_tos");
    required.add("home_ip");
  }

  if ([...kinds].some((kind) => kind === "wordstat_collect")) {
    const agent = scope.units.some(
      (unit) => unit.kind === "wordstat_collect" && unit.wordstatSource === "agent",
    );
    if (agent) required.add("wordstat_tos");
  }

  if (scope.kind === "neuro" || kinds.has("neuro_check")) {
    required.add("neuro_engine_tos");
    if (scope.neuroSessionScope === "workspace") {
      required.add("neuro_shared_account");
    }
  }

  if ([...kinds].some((kind) => LLM_KINDS.has(kind))) {
    required.add("llm_data_policy");
    required.add("go_tos");
  }

  return [...required];
}

export async function hasAcceptance(
  db: Database,
  userId: string,
  kind: AcceptanceKind,
): Promise<boolean> {
  const rows = await db
    .select({ id: acceptances.id })
    .from(acceptances)
    .where(
      and(
        eq(acceptances.userId, userId),
        eq(acceptances.kind, kind),
        eq(acceptances.version, ACCEPTANCE_VERSION),
      ),
    )
    .limit(1);
  return Boolean(rows[0]);
}

export async function assertAcceptances(
  db: Database,
  userId: string,
  required: readonly AcceptanceKind[],
): Promise<void> {
  const missing: AcceptanceKind[] = [];
  for (const kind of required) {
    if (!(await hasAcceptance(db, userId, kind))) {
      missing.push(kind);
    }
  }
  if (missing.length > 0) {
    throw new AcceptanceRequiredError(missing);
  }
}

export async function recordAcceptance(
  db: Database,
  userId: string,
  kind: AcceptanceKind,
): Promise<void> {
  await db
    .insert(acceptances)
    .values({ userId, kind, version: ACCEPTANCE_VERSION })
    .onConflictDoNothing();
}

export async function listAcceptances(db: Database, userId: string): Promise<string[]> {
  const rows = await db
    .select({ kind: acceptances.kind })
    .from(acceptances)
    .where(and(eq(acceptances.userId, userId), eq(acceptances.version, ACCEPTANCE_VERSION)));
  return rows.map((row) => row.kind);
}

/** Отзыв согласия: соответствующие инструменты снова падают в validation (§25). */
export async function revokeAcceptance(
  db: Database,
  userId: string,
  kind: AcceptanceKind,
): Promise<void> {
  await db
    .delete(acceptances)
    .where(
      and(
        eq(acceptances.userId, userId),
        eq(acceptances.kind, kind),
        eq(acceptances.version, ACCEPTANCE_VERSION),
      ),
    );
}
