import { and, eq } from "drizzle-orm";
import type { AcceptanceKind, UnitSpecInput } from "@seo/shared";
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

export interface AcceptanceScope {
  kind: "audit" | "tool" | "pipeline" | "import" | "neuro";
  units: readonly UnitSpecInput[];
  /** Метод сбора, уже разрешённый. */
  method?: "cloud" | "browser";
  /** Нейро-сессия workspace требует отдельного согласия. */
  neuroSessionScope?: "project" | "workspace";
}

const SERP_BROWSER_KINDS = new Set(["serp_collect", "serp_position_check"]);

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
      (unit) => unit.kind === "wordstat_collect" && unit.laneContext?.wordstatSource === "agent",
    );
    if (agent) required.add("wordstat_tos");
  }

  if (scope.kind === "neuro" || kinds.has("neuro_check")) {
    required.add("neuro_engine_tos");
    if (scope.neuroSessionScope === "workspace") {
      required.add("neuro_shared_account");
    }
  }

  if (kinds.has("llm_interpret")) {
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
