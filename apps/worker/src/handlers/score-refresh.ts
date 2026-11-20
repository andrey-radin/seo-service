import { computeSeoScore, RULES } from "@seo/core";
import { JobError, type Severity } from "@seo/shared";
import { scoreConfig } from "./crawl";
import type { DomainStore } from "./store";

/**
 * F-T2-14, шаг `scores`: пересчёт SEO-скора из уже сохранённых данных.
 *
 * Краул считает скор сам (§17.17), но сценарий полной диагностики требует
 * явного шага: к моменту `scores` в БД уже лежат findings краула и (если были)
 * находки других шагов, поэтому пересчёт делает итог согласованным, а не
 * «каким получился в середине». Формула та же — расхождений с краулом нет,
 * повторный запуск идемпотентен.
 */

export interface ScoreRefreshResult {
  value: number;
  crawlablePages: number;
  findings: number;
  rules: number;
  scoringVersion: string;
}

/** Строка из БД → доменный Severity; неизвестное значение считается info. */
export function asSeverity(value: string): Severity {
  return value === "critical" || value === "warning" ? value : "info";
}

export async function refreshSeoScore(
  store: DomainStore,
  runId: string,
): Promise<ScoreRefreshResult> {
  const pages = await store.listCrawlPages(runId);
  if (pages.length === 0) {
    throw new JobError("validation", "score_refresh: нет страниц краула для пересчёта скора");
  }
  const findings = await store.listFindings(runId);
  const scoring = await store.getActiveScoringConfig();
  const scoringVersion = scoring?.version ?? "1.0.0";

  const score = computeSeoScore({
    crawlablePages: pages.length,
    findings: findings.map((finding) => ({
      ruleId: finding.ruleId,
      severity: asSeverity(finding.severity),
      url: finding.url ?? "",
      message: "",
      data: {},
    })),
    rules: RULES,
    config: scoreConfig(scoring?.penalties),
  });

  await store.replaceScore(runId, {
    kind: "seo",
    scope: "site",
    value: score.value,
    breakdown: score.breakdown as unknown as Record<string, unknown>,
    scoringVersion,
  });

  return {
    value: score.value,
    crawlablePages: pages.length,
    findings: findings.length,
    rules: score.breakdown.entries.length,
    scoringVersion,
  };
}
