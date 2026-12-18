import { desc } from "drizzle-orm";
import type { Database } from "../client";
import { scoringConfig } from "../schema/index";

/** Активная конфигурация скоринга (§17.17): последняя по createdAt. */

export interface ActiveScoringConfig {
  version: string;
  thresholds: Record<string, number>;
  penalties: Record<string, unknown>;
}

export async function getActiveScoringConfig(db: Database): Promise<ActiveScoringConfig | null> {
  const rows = await db
    .select({
      version: scoringConfig.version,
      thresholds: scoringConfig.thresholds,
      penalties: scoringConfig.penalties,
    })
    .from(scoringConfig)
    .orderBy(desc(scoringConfig.createdAt))
    .limit(1);
  return rows[0] ?? null;
}
