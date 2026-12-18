/**
 * Explainable, deterministic SEO opportunity forecast.
 *
 * This is a planning heuristic, not a statistical model. Position CTR bands,
 * rank uplift, scenario realization and uncertainty are disclosed in the
 * returned assumptions so callers never have to present the output as a
 * precise prediction.
 */

export type SeoForecastSignal =
  | "queryFrequency"
  | "businessValue"
  | "currentPosition"
  | "domainAuthority"
  | "effort"
  | "baselineClicks"
  | "competitorStrength";

export type SeoForecastConfidence = "low" | "medium" | "high";

export interface SeoForecastInput {
  /** Monthly searches for the query; null/undefined means unknown. */
  queryFrequency: number | null | undefined;
  /** Normalized business value on a 0..100 scale. */
  businessValue: number | null | undefined;
  /** Current organic position (1-based); null/undefined means unknown. */
  currentPosition: number | null | undefined;
  /** Domain authority/strength on a 0..100 scale. */
  domainAuthority: number | null | undefined;
  /** Relative implementation effort on a 1..10 scale. */
  effort: number | null | undefined;
  /** Observed organic clicks for the same query and 30-day period. */
  baselineClicks: number | null | undefined;
  /** Optional competitor strength on a 0..100 scale. */
  competitorStrength?: number | null;
}

export interface ClickRange {
  min: number;
  max: number;
}

export interface SeoForecastResult {
  forecastPeriodDays: 30;
  clickRanges: Record<"conservative" | "base" | "upside", ClickRange> | null;
  confidence: SeoForecastConfidence;
  assumptions: readonly string[];
  missingSignals: readonly SeoForecastSignal[];
  /** Normalized 0..100 score; null when its required signals are unavailable. */
  priorityScore: number | null;
}

const CONFIDENCE_WEIGHTS: Record<SeoForecastConfidence, number> = {
  low: 0.5,
  medium: 0.75,
  high: 1,
};

const FORECAST_SIGNALS: readonly SeoForecastSignal[] = [
  "queryFrequency",
  "currentPosition",
  "domainAuthority",
  "effort",
  "baselineClicks",
  "competitorStrength",
];

export function computeSeoForecast(input: SeoForecastInput): SeoForecastResult {
  const assumptions: string[] = [
    "Forecast period: 30 days; queryFrequency and baselineClicks must use the same period and query scope.",
    "CTR bands by position: 1=28%, 2-3=16%, 4-5=10%, 6-10=5.5%, 11-20=2.5%, 21+=1.2%.",
    "Rank gain = round(sqrt(5 × effort) × (0.5 + domainAuthority / 100) × (1.5 − competitorStrength / 100)), capped at 0..30 positions; effort has diminishing returns.",
    "Incremental clicks = max(0, min(frequency × target CTR, frequency) − max(baseline clicks, frequency × current CTR)).",
    "Scenario realization of incremental clicks: conservative=50%, base=80%, upside=100%.",
    "Scenarios are planning ranges, not statistical confidence intervals, and may overlap.",
    "Priority = round(100 × businessValue / 100 × (base incremental clicks / frequency) × (5 / effort) × confidence weight), capped at 0..100; confidence weights low=0.5, medium=0.75, high=1.",
  ];

  const frequencyValue = nonNegativeFinite(input.queryFrequency);
  const frequency = frequencyValue === null ? null : Math.floor(frequencyValue);
  const baselineValue = nonNegativeFinite(input.baselineClicks);
  const baseline =
    baselineValue === null || frequency === null || baselineValue > frequency
      ? null
      : Math.floor(baselineValue);
  const businessValue = boundedFinite(input.businessValue, 0, 100);
  const positionValue = positiveFinite(input.currentPosition);
  const currentPosition = positionValue === null ? 20 : Math.max(1, Math.round(positionValue));
  const authorityValue = boundedFinite(input.domainAuthority, 0, 100);
  const domainAuthority = authorityValue ?? 50;
  const effortValue = boundedFinite(input.effort, 1, 10);
  const effort = effortValue ?? 5;
  const competitorValue = boundedFinite(input.competitorStrength, 0, 100);
  const competitorStrength = competitorValue ?? 50;

  const supplied: Readonly<Record<SeoForecastSignal, boolean>> = {
    queryFrequency: frequency !== null,
    businessValue: businessValue !== null,
    currentPosition: positionValue !== null,
    domainAuthority: authorityValue !== null,
    effort: effortValue !== null,
    baselineClicks: baseline !== null,
    competitorStrength: competitorValue !== null,
  };
  const missingSignals = (Object.keys(supplied) as SeoForecastSignal[]).filter(
    (signal) => !supplied[signal],
  );
  const missingForecastCount = FORECAST_SIGNALS.filter((signal) => !supplied[signal]).length;
  const confidence: SeoForecastConfidence =
    frequency === null || baseline === null
      ? "low"
      : missingForecastCount === 0
        ? "high"
        : missingForecastCount === 1
          ? "medium"
          : "low";

  if (positionValue === null) {
    assumptions.push("Missing/invalid currentPosition; neutral default currentPosition=20 used.");
  }
  if (authorityValue === null) {
    assumptions.push("Missing/invalid domainAuthority; neutral default domainAuthority=50 used.");
  }
  if (effortValue === null) {
    assumptions.push("Missing/invalid effort; neutral default effort=5 used.");
  }
  if (competitorValue === null) {
    assumptions.push("Missing/invalid competitorStrength; neutral default competitorStrength=50 used.");
  }
  if (baselineValue !== null && baseline === null && frequency !== null) {
    assumptions.push(
      "baselineClicks exceeds queryFrequency and is treated as missing because the periods or query scopes may differ.",
    );
  }

  if (frequency === null || baseline === null) {
    assumptions.push("Click ranges are unavailable without valid queryFrequency and baselineClicks.");
    if (businessValue === null) {
      assumptions.push("Priority is unavailable without businessValue.");
    }
    return {
      forecastPeriodDays: 30,
      clickRanges: null,
      confidence,
      assumptions,
      missingSignals,
      priorityScore: null,
    };
  }

  const rankGain = Math.min(
    30,
    Math.max(
      0,
      Math.round(
        Math.sqrt(5 * effort) *
          (0.5 + domainAuthority / 100) *
          (1.5 - competitorStrength / 100),
      ),
    ),
  );
  const targetPosition = Math.max(1, currentPosition - rankGain);
  const currentCtr = ctrForPosition(currentPosition);
  const targetCtr = ctrForPosition(targetPosition);
  const incrementalClicks = Math.max(
    0,
    Math.min(frequency * targetCtr, frequency) - Math.max(baseline, frequency * currentCtr),
  );

  const uncertaintyRate = Math.min(
    0.15,
    0.03 + 0.02 * (1 - domainAuthority / 100) + 0.01 * missingForecastCount,
  );
  const uncertainty = Math.max(1, Math.ceil(frequency * uncertaintyRate));
  assumptions.push(
    `All scenarios use the same ±${uncertainty} click uncertainty (${Math.round(uncertaintyRate * 100)}% of frequency); bounds are floored at baseline and capped at frequency.`,
  );

  const scenarioPoint = (realization: number, round: (value: number) => number): number =>
    baseline + round(incrementalClicks * realization);
  const toRange = (point: number): ClickRange => ({
    min: Math.max(baseline, point - uncertainty),
    max: Math.min(frequency, point + uncertainty),
  });
  const conservativePoint = scenarioPoint(0.5, Math.floor);
  const basePoint = scenarioPoint(0.8, Math.round);
  const upsidePoint = scenarioPoint(1, Math.round);
  const clickRanges = {
    conservative: toRange(conservativePoint),
    base: toRange(basePoint),
    upside: toRange(upsidePoint),
  };

  let priorityScore: number | null = null;
  if (businessValue !== null) {
    const incrementalShare = frequency === 0 ? 0 : (basePoint - baseline) / frequency;
    priorityScore = clamp(
      Math.round(
        100 *
          (businessValue / 100) *
          incrementalShare *
          (5 / effort) *
          CONFIDENCE_WEIGHTS[confidence],
      ),
      0,
      100,
    );
  } else {
    assumptions.push("Priority is unavailable without businessValue.");
  }

  return {
    forecastPeriodDays: 30,
    clickRanges,
    confidence,
    assumptions,
    missingSignals,
    priorityScore,
  };
}

function ctrForPosition(position: number): number {
  if (position <= 1) return 0.28;
  if (position <= 3) return 0.16;
  if (position <= 5) return 0.1;
  if (position <= 10) return 0.055;
  if (position <= 20) return 0.025;
  return 0.012;
}

function finite(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function nonNegativeFinite(value: number | null | undefined): number | null {
  const parsed = finite(value);
  return parsed !== null && parsed >= 0 ? parsed : null;
}

function positiveFinite(value: number | null | undefined): number | null {
  const parsed = finite(value);
  return parsed !== null && parsed > 0 ? parsed : null;
}

function boundedFinite(
  value: number | null | undefined,
  min: number,
  max: number,
): number | null {
  const parsed = finite(value);
  return parsed === null ? null : clamp(parsed, min, max);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
