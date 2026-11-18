/**
 * Google-интеграции: PageSpeed Insights (PSI), Search Console (GSC).
 * Порт донорского lib/integrations.ts (seo-center, SHA 459da797..),
 * функции psiCheck/gscSites/gscQueries. См. THIRD_PARTY_NOTICES.md.
 *
 * Данные типизированы контрактами `@seo/shared/contracts/integrations` (Zod).
 * Персональные данные не хранятся; URL не логируются в деталях ошибок.
 */

import {
  type IntegrationKind,
  type IntegrationResult,
  type PsiData,
  type GscSite,
  type GscQueryRow,
  safeIntegrationResult,
} from "@seo/shared";
import { apiJson, type FetchLike } from "./http";

const PSI_URL = "https://pagespeedonline.googleapis.com/pagespeedonline/v5/runPagespeed";
const GSC_URL = "https://www.googleapis.com/webmasters/v3";

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function round(value: number, digits = 0): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function dateError(value: string): string | null {
  if (!ISO_DATE.test(value)) return `Некорректная дата "${value}": нужен формат YYYY-MM-DD`;
  const parsed = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    return `Некорректная дата "${value}": нужен формат YYYY-MM-DD`;
  }
  return null;
}

function fail(kind: IntegrationKind, summary: string, error: string): IntegrationResult {
  return { ok: false, kind, summary, error };
}

interface PsiRawCategory {
  score?: unknown;
}

interface PsiRawJson {
  id?: unknown;
  lighthouseResult?: {
    categories?: Record<string, PsiRawCategory>;
    audits?: Record<string, { numericValue?: unknown }>;
  };
  loadingExperience?: {
    metrics?: Record<string, { percentile?: unknown }>;
  };
}

export interface PsiInput {
  url: string;
  apiKey?: string;
  strategy?: "mobile" | "desktop";
  fetchImpl?: FetchLike;
}

/**
 * PSI с детальными сублимитами (lighthouse) и полевыми (field) метриками.
 * Без apiKey PSI отвечает 403 — возвращаем честный отказ, а не пустые данные.
 */
export async function psiCheck(input: PsiInput): Promise<IntegrationResult> {
  const strategy = input.strategy ?? "mobile";
  const summary = `PageSpeed Insights (${strategy}): ${input.url}`;
  if (!input.url) return fail("psi", summary, "Укажите URL страницы");
  if (!input.apiKey) {
    return fail(
      "psi",
      summary,
      "Нужен API-ключ Google: передайте apiKey или задайте GOOGLE_PSI_API_KEY (без ключа PSI отвечает 403)",
    );
  }

  const params = new URLSearchParams({ url: input.url, key: input.apiKey, strategy });
  for (const category of ["performance", "seo", "accessibility", "best-practices"]) {
    params.append("category", category);
  }

  const response = await apiJson<PsiRawJson>(input.fetchImpl, `${PSI_URL}?${params.toString()}`);
  if (!response.ok) return fail("psi", summary, response.error);
  const json = response.json;

  const categories = json?.lighthouseResult?.categories ?? {};
  const audits = json?.lighthouseResult?.audits ?? {};
  const audit = (id: string): number | null => num(audits[id]?.numericValue);
  const score = (id: string): number | null => {
    const value = num(categories[id]?.score);
    return value === null ? null : Math.round(value * 100);
  };
  const percentile = (key: string): number | null =>
    num(json?.loadingExperience?.metrics?.[key]?.percentile);

  const auditRounded = (id: string, digits = 0): number | null => {
    const value = audit(id);
    return value === null ? null : round(value, digits);
  };

  const lab = {
    lcpMs: auditRounded("largest-contentful-paint"),
    cls: auditRounded("cumulative-layout-shift", 3),
    inpMs: auditRounded("interaction-to-next-paint"),
    tbtMs: auditRounded("total-blocking-time"),
  };
  const scores = {
    performance: score("performance"),
    seo: score("seo"),
    accessibility: score("accessibility"),
    bestPractices: score("best-practices"),
  };

  const fieldCls = percentile("CUMULATIVE_LAYOUT_SHIFT_SCORE");
  const field = {
    lcpMs: percentile("LARGEST_CONTENTFUL_PAINT_MS"),
    cls: fieldCls === null ? null : round(fieldCls / 100, 3),
    inpMs: percentile("INTERACTION_TO_NEXT_PAINT"),
  };
  const hasField = field.lcpMs !== null || field.cls !== null || field.inpMs !== null;

  const parts = [
    `performance ${scores.performance ?? "—"}`,
    `SEO ${scores.seo ?? "—"}`,
    lab.lcpMs === null ? null : `LCP ${round(lab.lcpMs / 1000, 1)} с`,
    lab.cls === null ? null : `CLS ${lab.cls}`,
    lab.inpMs !== null ? `INP ${lab.inpMs} мс` : lab.tbtMs !== null ? `TBT ${lab.tbtMs} мс` : null,
  ].filter((part): part is string => Boolean(part));

  const data: PsiData = {
    url: typeof json?.id === "string" ? json.id : input.url,
    strategy,
    scores,
    lab,
    field: hasField ? field : null,
  };

  return safeIntegrationResult({
    ok: true,
    kind: "psi",
    summary: `PageSpeed Insights (${strategy}): ${parts.join(", ")}`,
    data,
  });
}

export interface GscSitesInput {
  token: string;
  fetchImpl?: FetchLike;
}

export async function gscSites(input: GscSitesInput): Promise<IntegrationResult> {
  const summary = "Search Console: список сайтов";
  const response = await apiJson<{ siteEntry?: Array<{ siteUrl?: unknown; permissionLevel?: unknown }> }>(
    input.fetchImpl,
    `${GSC_URL}/sites`,
    { headers: headersToken("Bearer", input.token) },
  );
  if (!response.ok) return fail("gsc", summary, response.error);

  const sites: GscSite[] = (response.json?.siteEntry ?? []).map((site) => ({
    siteUrl: String(site?.siteUrl ?? ""),
    permissionLevel: String(site?.permissionLevel ?? ""),
  }));

  return safeIntegrationResult({
    ok: true,
    kind: "gsc",
    summary: `Search Console: ${sites.length} сайтов`,
    data: { sites },
  });
}

export interface GscQueriesInput {
  token: string;
  siteUrl: string;
  startDate: string;
  endDate: string;
  limit?: number;
  fetchImpl?: FetchLike;
}

export async function gscQueries(input: GscQueriesInput): Promise<IntegrationResult> {
  const summary = `Search Console: топ запросов ${input.startDate}..${input.endDate}`;
  const invalidDate = dateError(input.startDate) ?? dateError(input.endDate);
  if (invalidDate) return fail("gsc", summary, invalidDate);

  const url = `${GSC_URL}/sites/${encodeURIComponent(input.siteUrl)}/searchAnalytics/query`;
  const body = JSON.stringify({
    startDate: input.startDate,
    endDate: input.endDate,
    dimensions: ["query"],
    rowLimit: input.limit ?? 100,
  });

  const response = await apiJson<{ rows?: Array<{ keys?: unknown[]; clicks?: unknown; impressions?: unknown; ctr?: unknown; position?: unknown }> }>(
    input.fetchImpl,
    url,
    {
      method: "POST",
      headers: { ...headersToken("Bearer", input.token), "Content-Type": "application/json" },
      body,
    },
  );
  if (!response.ok) return fail("gsc", summary, response.error);

  const queries: GscQueryRow[] = (response.json?.rows ?? []).map((row) => ({
    query: String(row?.keys?.[0] ?? ""),
    clicks: num(row?.clicks) ?? 0,
    impressions: num(row?.impressions) ?? 0,
    ctr: round(num(row?.ctr) ?? 0, 4),
    position: round(num(row?.position) ?? 0, 1),
  }));

  return safeIntegrationResult({
    ok: true,
    kind: "gsc",
    summary: `Search Console: ${queries.length} запросов ${input.startDate}..${input.endDate}`,
    data: { queries },
  });
}

function headersToken(prefix: string, token: string): Record<string, string> {
  return { Authorization: `${prefix} ${token}` };
}
