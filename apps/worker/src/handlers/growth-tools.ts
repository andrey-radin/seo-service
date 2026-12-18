import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { z } from "zod";
import {
  articlePlainText,
  auditNearDuplicate,
  contentArticleSchema,
  type DuplicateCandidate,
} from "@seo/content";
import { extractPageFacts } from "@seo/core";
import { JobError, uuidSchema } from "@seo/shared";
import type { ContentRunContext, ContentStore } from "./content-store";
import type { DomainStore } from "./store";
import type { HandlerResult, JobContext, JobHandler } from "./types";

/**
 * P4 growth tools: persisted article/evidence reads, a local SVG template and
 * strategy recommendation snapshots. No network, LLM, credits or content-state
 * transitions are performed here.
 */

export interface GrowthDuplicateVersion {
  workspaceId: string;
  projectId: string;
  itemId: string;
  slug: string;
  primaryUrl: string | null;
  itemStatus: string;
  versionId: string;
  versionNo: number;
  stage: string;
  schemaVersion: string;
  content: unknown;
}

export interface GrowthAssetRecord {
  id: string;
  workspaceId: string;
  itemId: string;
  versionId: string | null;
  kind: string;
  path: string;
  url: string | null;
  alt: string | null;
  license: string | null;
  mimeType: string | null;
  width: number | null;
  height: number | null;
  status: string;
  metadata: Record<string, unknown>;
  createdAt: Date;
}

export interface LocalCoverRecord {
  projectId: string;
  itemId: string;
  versionId: string;
  kind: "cover";
  path: string;
  alt: string;
  license: string;
  mimeType: "image/svg+xml";
  width: number;
  height: number;
  status: "ready";
  metadata: Record<string, unknown>;
}

export interface GrowthGateEvidence {
  workspaceId: string;
  projectId: string;
  id: string;
  itemId: string;
  versionId: string;
  gateId: string;
  status: "fail" | "error";
  evaluatorVersion: string;
  evidenceRefs: string[];
  createdAt: Date;
}

export interface GrowthPublicationEvidence {
  workspaceId: string;
  projectId: string;
  id: string;
  itemId: string;
  versionId: string;
  operation: string;
  status: string;
  error: string | null;
  liveVerifiedAt: Date | null;
  publishedAt: Date | null;
  updatedAt: Date;
}

export interface GrowthFindingEvidence {
  workspaceId: string;
  projectId: string;
  id: string;
  runId: string;
  ruleId: string;
  severity: string;
  url: string | null;
  evidenceRefs: string[];
  createdAt: Date;
}

export interface GrowthEvidenceSnapshot {
  gates: GrowthGateEvidence[];
  publications: GrowthPublicationEvidence[];
  findings: GrowthFindingEvidence[];
  truncated: { gates: boolean; publications: boolean; findings: boolean };
}

export interface GrowthRecommendationInput {
  dedupeKey: string;
  itemId?: string;
  type: string;
  priority: 1 | 2 | 3;
  title: string;
  rationale: string;
  evidenceRefs: string[];
  data: Record<string, unknown>;
}

export interface PersistedGrowthRecommendation {
  id: string;
  itemId: string | null;
  type: string;
  priority: number;
  title: string;
  rationale: string;
  evidenceRefs: string[];
  data: Record<string, unknown>;
  status: string;
  expiresAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

/** Narrow ports; main.ts adapts the @seo/db repositories after barrel wiring. */
export interface GrowthToolsRepository {
  listDuplicateVersions(
    context: ContentRunContext,
    input: { projectId: string; maxItems: number; sourceItemId?: string; sourceVersionId?: string },
  ): Promise<{ versions: GrowthDuplicateVersion[]; truncated: boolean }>;
  assertCoverOwnership(
    context: ContentRunContext,
    input: { projectId: string; itemId: string; versionId: string },
  ): Promise<void>;
  saveCover(context: ContentRunContext, input: LocalCoverRecord): Promise<{ asset: GrowthAssetRecord; reused: boolean }>;
  readEvidence(
    context: ContentRunContext,
    input: { projectId: string; now: Date; lookbackDays: number; stalePublicationDays: number },
  ): Promise<GrowthEvidenceSnapshot>;
  saveRecommendations(
    context: ContentRunContext,
    input: { projectId: string; now: Date; expiresAt: Date; recommendations: readonly GrowthRecommendationInput[] },
  ): Promise<{ recommendations: PersistedGrowthRecommendation[]; created: number; updated: number; reused: number }>;
}

export interface GrowthToolsHandlerOptions {
  contentStore: ContentStore;
  repository: GrowthToolsRepository;
  now?: () => Date;
}

const projectSchema = z.object({ projectId: uuidSchema });
const nearDuplicateSchema = projectSchema.extend({
  sourceItemId: uuidSchema.optional(),
  sourceVersionId: uuidSchema.optional(),
  maxItems: z.int().min(2).max(500).default(200),
}).refine(
  (input) => Boolean(input.sourceItemId) === Boolean(input.sourceVersionId),
  { message: "sourceItemId и sourceVersionId задаются вместе", path: ["sourceVersionId"] },
);
const imageCoverSchema = projectSchema.extend({
  itemId: uuidSchema,
  versionId: uuidSchema,
  title: z.string().trim().min(1).max(160),
  brand: z.string().trim().max(120).optional(),
  subtitle: z.string().trim().max(200).optional(),
  alt: z.string().trim().min(1).max(500).optional(),
});
const growthAdviceSchema = projectSchema.extend({
  lookbackDays: z.int().min(1).max(365).default(28),
  expiresInDays: z.int().min(1).max(90).default(14),
  maxRecommendations: z.int().min(1).max(100).default(50),
});

function parsePayload<T>(kind: string, schema: z.ZodType<T>, payload: unknown): T {
  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    throw new JobError("validation", `${kind}: ${parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`).join("; ")}`);
  }
  return parsed.data;
}

function requireServiceLane(ctx: JobContext, kind: string): void {
  if (ctx.job.lane !== "service") {
    throw new JobError("engine_unavailable", `${kind}: детерминированный growth tool работает только в service-lane`);
  }
}

function requireProject(context: ContentRunContext, projectId: string, kind: string): void {
  if (context.projectId !== projectId) {
    throw new JobError("validation", `${kind}: payload.projectId не совпадает с проектом запуска`);
  }
}

function assertVersionScope(context: ContentRunContext, version: GrowthDuplicateVersion, kind: string): void {
  if (version.workspaceId !== context.actor.workspaceId || version.projectId !== context.projectId) {
    throw new JobError("no_rights", `${kind}: repository returned a version outside the run tenant/project`);
  }
}

function assertEvidenceScope(context: ContentRunContext, evidence: GrowthEvidenceSnapshot, kind: string): void {
  for (const row of [...evidence.gates, ...evidence.publications, ...evidence.findings]) {
    if (row.workspaceId !== context.actor.workspaceId || row.projectId !== context.projectId) {
      throw new JobError("no_rights", `${kind}: repository returned evidence outside the run tenant/project`);
    }
  }
}

export interface ExtractedDuplicateCandidate {
  candidate: DuplicateCandidate;
  extraction: "article_sections" | "html_main";
}

/** Structured articles already represent <main>; raw HTML must contain <main>. */
export function extractDuplicateCandidate(
  content: unknown,
  url: string,
): { ok: true; value: ExtractedDuplicateCandidate } | { ok: false; reason: string } {
  const article = contentArticleSchema.safeParse(content);
  if (article.success) {
    return {
      ok: true,
      value: {
        candidate: { id: "", url, title: article.data.title, mainText: articlePlainText(article.data) },
        extraction: "article_sections",
      },
    };
  }
  if (typeof content !== "string") return { ok: false, reason: "unsupported_article_version" };
  const mainMatches = [...content.matchAll(/<main\b[^>]*>([\s\S]*?)<\/main>/giu)];
  if (mainMatches.length === 0) return { ok: false, reason: "html_main_missing" };
  const facts = extractPageFacts(content, url);
  if (facts.metaRobots?.split(/[\s,]+/u).some((token) => token.toLowerCase() === "noindex")) {
    return { ok: false, reason: "noindex" };
  }
  const mainText = extractPageFacts(mainMatches.map((match) => match[1] ?? "").join("\n"), url).text;
  if (!mainText.trim()) return { ok: false, reason: "html_main_empty" };
  const title = facts.title ?? facts.h1[0] ?? "";
  if (!title) return { ok: false, reason: "title_missing" };
  return { ok: true, value: { candidate: { id: "", url, title, mainText }, extraction: "html_main" } };
}

export interface NearDuplicateAuditReport {
  status: "done" | "partial" | "unavailable";
  projectId: string;
  generatedAt: string;
  algorithm: {
    titleJaccard: number;
    bodyJaccard: number;
    mainContainment: number;
    ngramSize: number;
  };
  source: { itemId: string; versionId: string } | null;
  itemLimit: number;
  truncated: boolean;
  selectedVersions: number;
  comparedVersions: number;
  skippedVersions: Array<{ itemId: string; versionId: string; reason: string }>;
  matches: Array<{
    sourceItemId: string;
    sourceVersionId: string;
    candidateItemId: string;
    candidateVersionId: string;
    titleSimilarity: number;
    containment: number;
    jaccard: number;
    reasons: string[];
  }>;
  notes: string[];
}

export async function auditPersistedNearDuplicates(input: {
  context: ContentRunContext;
  query: { projectId: string; maxItems: number; sourceItemId?: string; sourceVersionId?: string };
  repository: GrowthToolsRepository;
  now: Date;
}): Promise<NearDuplicateAuditReport> {
  const loaded = await input.repository.listDuplicateVersions(input.context, input.query);
  const seen = new Set<string>();
  const candidates: Array<{ row: GrowthDuplicateVersion; candidate: DuplicateCandidate; extraction: string }> = [];
  const skippedVersions: NearDuplicateAuditReport["skippedVersions"] = [];
  for (const row of loaded.versions) {
    assertVersionScope(input.context, row, "near_duplicate_audit");
    if (seen.has(row.versionId)) throw new JobError("parse_error", "near_duplicate_audit: duplicate version returned by repository");
    seen.add(row.versionId);
    const extracted = extractDuplicateCandidate(row.content, row.primaryUrl ?? `/${row.slug}`);
    if (!extracted.ok) {
      skippedVersions.push({ itemId: row.itemId, versionId: row.versionId, reason: extracted.reason });
      continue;
    }
    candidates.push({
      row,
      candidate: { ...extracted.value.candidate, id: row.versionId },
      extraction: extracted.value.extraction,
    });
  }

  const matches: NearDuplicateAuditReport["matches"] = [];
  const source = input.query.sourceItemId && input.query.sourceVersionId
    ? candidates.find((entry) => entry.row.itemId === input.query.sourceItemId && entry.row.versionId === input.query.sourceVersionId)
    : null;
  if (input.query.sourceItemId && !source) {
    skippedVersions.push({
      itemId: input.query.sourceItemId,
      versionId: input.query.sourceVersionId!,
      reason: "source_article_not_comparable",
    });
  }
  const pairs: Array<[(typeof candidates)[number], (typeof candidates)[number]]> = [];
  if (source) {
    for (const candidate of candidates) {
      if (candidate.row.itemId !== source.row.itemId) pairs.push([source, candidate]);
    }
  } else if (!input.query.sourceItemId) {
    for (let left = 0; left < candidates.length; left += 1) {
      for (let right = left + 1; right < candidates.length; right += 1) {
        const first = candidates[left]!;
        const second = candidates[right]!;
        if (first.row.itemId !== second.row.itemId) pairs.push([first, second]);
      }
    }
  }
  for (const [first, second] of pairs) {
    for (const match of auditNearDuplicate(first.candidate, [second.candidate])) {
      matches.push({
        sourceItemId: first.row.itemId,
        sourceVersionId: first.row.versionId,
        candidateItemId: second.row.itemId,
        candidateVersionId: second.row.versionId,
        titleSimilarity: match.titleSimilarity,
        containment: match.containment,
        jaccard: match.jaccard,
        reasons: match.reasons,
      });
    }
  }
  matches.sort((left, right) => right.containment - left.containment
    || right.titleSimilarity - left.titleSimilarity
    || left.sourceVersionId.localeCompare(right.sourceVersionId)
    || left.candidateVersionId.localeCompare(right.candidateVersionId));
  const notes = [
    "Сравниваются только текущие draft/live версии неархивных статей проекта; исторические версии не участвуют.",
    "Для HTML берётся только <main>; structured article использует те же разделы, что и существующий content gate.",
  ];
  if (loaded.truncated) notes.push(`Достигнут лимит ${input.query.maxItems} items: аудит неполон.`);
  if (skippedVersions.length > 0) notes.push("Часть версий пропущена; причины перечислены в skippedVersions.");
  const status = candidates.length < 2 ? "unavailable" : skippedVersions.length > 0 || loaded.truncated ? "partial" : "done";
  return {
    status,
    projectId: input.context.projectId,
    generatedAt: input.now.toISOString(),
    algorithm: { titleJaccard: 0.8, bodyJaccard: 0.85, mainContainment: 0.45, ngramSize: 5 },
    source: input.query.sourceItemId && input.query.sourceVersionId
      ? { itemId: input.query.sourceItemId, versionId: input.query.sourceVersionId }
      : null,
    itemLimit: input.query.maxItems,
    truncated: loaded.truncated,
    selectedVersions: loaded.versions.length,
    comparedVersions: candidates.length,
    skippedVersions,
    matches,
    notes,
  };
}

export function createNearDuplicateAuditHandler(
  store: DomainStore,
  options: GrowthToolsHandlerOptions,
): JobHandler {
  return {
    id: "near_duplicate_audit",
    kinds: ["near_duplicate_audit"],
    async handle(ctx): Promise<HandlerResult> {
      requireServiceLane(ctx, "near_duplicate_audit");
      const payload = parsePayload("near_duplicate_audit", nearDuplicateSchema, ctx.job.payload);
      const report = await options.contentStore.withRun(ctx.job.runId, async (context) => {
        requireProject(context, payload.projectId, "near_duplicate_audit");
        return auditPersistedNearDuplicates({
          context,
          query: payload,
          repository: options.repository,
          now: (options.now ?? (() => new Date()))(),
        });
      });
      await store.updateRunManifest(ctx.job.runId, { nearDuplicateAudit: report });
      return { completeness: report.status === "done" ? 1 : report.status === "partial" ? 0.5 : 0 };
    },
  };
}

export const LOCAL_COVER_WIDTH = 1_200;
export const LOCAL_COVER_HEIGHT = 630;
export const LOCAL_COVER_LICENSE = "LicenseRef-Proprietary";
export const LOCAL_COVER_TEMPLATE = "local-svg-cover.v1";

/** XML 1.0-safe text: invalid controls/surrogates are removed before escaping. */
export function escapeXml(value: string): string {
  const valid = Array.from(value).filter((character) => {
    const point = character.codePointAt(0)!;
    return point === 0x9 || point === 0xa || point === 0xd
      || (point >= 0x20 && point <= 0xd7ff)
      || (point >= 0xe000 && point <= 0xfffd)
      || (point >= 0x10000 && point <= 0x10ffff);
  }).join("");
  return valid.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;")
    .replace(/"/gu, "&quot;").replace(/'/gu, "&apos;");
}

function wrapSvgText(value: string, maxCharacters: number, maxLines: number): string[] {
  const words = Array.from(value.trim()).join("").split(/\s+/u).filter(Boolean);
  const lines: string[] = [];
  let current = "";
  let consumed = false;
  for (const word of words) {
    let rest = word;
    while (Array.from(rest).length > maxCharacters) {
      if (current) {
        lines.push(current);
        current = "";
      }
      lines.push(Array.from(rest).slice(0, maxCharacters).join(""));
      rest = Array.from(rest).slice(maxCharacters).join("");
      consumed = true;
      if (lines.length === maxLines) break;
    }
    if (lines.length === maxLines) {
      consumed = true;
      break;
    }
    const candidate = current ? `${current} ${rest}` : rest;
    if (Array.from(candidate).length > maxCharacters) {
      lines.push(current);
      current = rest;
    } else {
      current = candidate;
    }
  }
  if (current && lines.length < maxLines) lines.push(current);
  if (lines.length === maxLines && (consumed || words.join(" ") !== lines.join(" "))) {
    lines[maxLines - 1] = `${Array.from(lines[maxLines - 1]!).slice(0, maxCharacters - 1).join("")}…`;
  }
  return lines;
}

export function renderLocalCoverSvg(input: {
  title: string;
  brand?: string;
  subtitle?: string;
  width?: number;
  height?: number;
}): string {
  const width = input.width ?? LOCAL_COVER_WIDTH;
  const height = input.height ?? LOCAL_COVER_HEIGHT;
  const palettes = [
    ["#101828", "#175cd3", "#84adff"],
    ["#12201c", "#087443", "#6ce9a6"],
    ["#241734", "#7a3eb1", "#d6bbfb"],
  ] as const;
  const digest = createHash("sha256").update(input.title).digest();
  const palette = palettes[digest[0]! % palettes.length]!;
  const titleLines = wrapSvgText(input.title, 34, 3);
  const subtitleLines = wrapSvgText(input.subtitle ?? "", 54, 2);
  const brand = escapeXml(input.brand?.trim() || "SEO");
  const title = escapeXml(input.title);
  const subtitle = escapeXml(input.subtitle?.trim() || "");
  const titleSvg = titleLines.map((line, index) =>
    `<text x="80" y="${285 + index * 82}" font-size="66" font-weight="700" fill="#ffffff">${escapeXml(line)}</text>`).join("");
  const subtitleSvg = subtitleLines.map((line, index) =>
    `<text x="82" y="${525 + index * 34}" font-size="28" fill="#d0d5dd">${escapeXml(line)}</text>`).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-labelledby="cover-title cover-desc">
  <title id="cover-title">${title}</title>
  <desc id="cover-desc">${subtitle || title}</desc>
  <defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${palette[0]}"/><stop offset="1" stop-color="${palette[1]}"/></linearGradient></defs>
  <rect width="${width}" height="${height}" fill="url(#bg)"/>
  <circle cx="${width - 90}" cy="90" r="230" fill="${palette[2]}" opacity="0.16"/>
  <path d="M0 ${height - 120} C 320 ${height - 240}, 760 ${height - 40}, ${width} ${height - 180} L ${width} ${height} L 0 ${height} Z" fill="${palette[2]}" opacity="0.12"/>
  <text x="82" y="105" font-family="Arial, Helvetica, sans-serif" font-size="30" font-weight="700" letter-spacing="2" fill="${palette[2]}">${brand}</text>
  <g font-family="Arial, Helvetica, sans-serif">${titleSvg}${subtitleSvg}</g>
  <text x="${width - 80}" y="${height - 48}" text-anchor="end" font-family="Arial, Helvetica, sans-serif" font-size="20" fill="#98a2b3">${escapeXml(LOCAL_COVER_TEMPLATE)}</text>
</svg>
`;
}

function localAssetPath(ctx: JobContext, itemId: string, versionId: string, hash: string): string {
  const root = resolve(ctx.env.REPORTS_DIR);
  const path = resolve(root, ctx.job.runId, "content-assets", itemId, versionId, `cover-${hash.slice(0, 20)}.svg`);
  const rel = relative(root, path);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) throw new JobError("validation", "image_cover: unsafe local asset path");
  return path;
}

function writeDeterministicFile(path: string, bytes: string): { created: boolean; sha256: string } {
  mkdirSync(resolve(path, ".."), { recursive: true });
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  try {
    writeFileSync(path, bytes, { encoding: "utf8", flag: "wx" });
    return { created: true, sha256 };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    const existing = readFileSync(path);
    const existingHash = createHash("sha256").update(existing).digest("hex");
    if (existingHash !== sha256) throw new Error("Existing deterministic cover has different bytes");
    return { created: false, sha256 };
  }
}

export function createImageCoverHandler(
  store: DomainStore,
  options: GrowthToolsHandlerOptions,
): JobHandler {
  return {
    id: "image_cover",
    kinds: ["image_cover"],
    async handle(ctx): Promise<HandlerResult> {
      requireServiceLane(ctx, "image_cover");
      const payload = parsePayload("image_cover", imageCoverSchema, ctx.job.payload);
      const now = (options.now ?? (() => new Date()))();
      const report = await options.contentStore.withRun(ctx.job.runId, async (context) => {
        requireProject(context, payload.projectId, "image_cover");
        await options.repository.assertCoverOwnership(context, payload);
        const svg = renderLocalCoverSvg(payload);
        const sha256 = createHash("sha256").update(svg).digest("hex");
        const dedupeKey = `local-cover:${LOCAL_COVER_TEMPLATE}:${sha256}`;
        const path = localAssetPath(ctx, payload.itemId, payload.versionId, sha256);
        let created = false;
        try {
          const written = writeDeterministicFile(path, svg);
          created = written.created;
          const saved = await options.repository.saveCover(context, {
            projectId: payload.projectId,
            itemId: payload.itemId,
            versionId: payload.versionId,
            kind: "cover",
            path,
            alt: payload.alt ?? `Обложка статьи «${payload.title}»`,
            license: LOCAL_COVER_LICENSE,
            mimeType: "image/svg+xml",
            width: LOCAL_COVER_WIDTH,
            height: LOCAL_COVER_HEIGHT,
            status: "ready",
            metadata: {
              dedupeKey,
              sha256: written.sha256,
              bytes: Buffer.byteLength(svg),
              template: LOCAL_COVER_TEMPLATE,
              provider: "local_svg",
              title: payload.title,
              brand: payload.brand ?? null,
              subtitle: payload.subtitle ?? null,
              licenseNote: "Локальный шаблон проекта; внешние изображения, шрифты и API не используются.",
              generatedAt: now.toISOString(),
            },
          });
          return { ...saved, sha256, bytes: Buffer.byteLength(svg) };
        } catch (error) {
          if (created) {
            try { rmSync(path, { force: true }); } catch { /* Preserve the original failure. */ }
          }
          throw error;
        }
      });
      await store.updateRunManifest(ctx.job.runId, { imageCover: report });
      return { completeness: 1 };
    },
  };
}

function uniqueRefs(refs: readonly string[]): string[] {
  return [...new Set(refs.filter((ref) => Boolean(ref)))];
}

export interface RefreshScoreInput {
  ageDays: number;
  verificationAgeDays: number | null;
  blockingGateFailures: number;
  factIssues: number;
  recentRefreshes: number;
  positionDrop: number | null;
}

export interface RefreshScore {
  score: number;
  priority: 1 | 2 | 3;
  confidence: "low" | "medium";
  reasons: string[];
  missingSignals: string[];
}

/** Explainable 0..100 refresh priority. Missing signals never become zeroes. */
export function scoreRefreshCandidate(input: RefreshScoreInput): RefreshScore {
  const reasons: string[] = [];
  const missingSignals: string[] = [];
  let score = 0;
  if (input.ageDays >= 180) { score += 25; reasons.push("age>=180d"); }
  if (input.verificationAgeDays !== null && input.verificationAgeDays > 90) {
    score += 15;
    reasons.push("verification>90d");
  } else if (input.verificationAgeDays === null) missingSignals.push("verification_age");
  if (input.blockingGateFailures >= 1) {
    score += 25;
    reasons.push("blocking_gates>=1");
  }
  if (input.factIssues >= 1) {
    score += 20;
    reasons.push("fact_issues>=1");
  }
  if (input.positionDrop !== null && input.positionDrop >= 5) {
    score += 15;
    reasons.push("position_drop>=5");
  } else if (input.positionDrop === null) missingSignals.push("position_drop");
  if (input.recentRefreshes > 0) score = Math.max(0, score - 10);
  score = Math.min(100, score);
  return {
    score,
    priority: score >= 70 ? 1 : score >= 25 ? 2 : 3,
    confidence: input.positionDrop !== null && (input.blockingGateFailures > 0 || input.factIssues > 0) ? "medium" : "low",
    reasons,
    missingSignals: [...missingSignals, "url_level_traffic", "competitor_change"],
  };
}

/** Pure deterministic prioritization over already persisted evidence. */
export function buildGrowthRecommendations(
  evidence: GrowthEvidenceSnapshot,
  options: { now?: Date } = {},
): GrowthRecommendationInput[] {
  const recommendations: GrowthRecommendationInput[] = [];
  const now = options.now ?? new Date();
  const refreshBefore = new Date(now.getTime() - 180 * 86_400_000);
  const gateFailuresByItem = new Map<string, number>();
  for (const gate of evidence.gates) {
    gateFailuresByItem.set(gate.itemId, (gateFailuresByItem.get(gate.itemId) ?? 0) + 1);
  }
  for (const gate of evidence.gates) {
    recommendations.push({
      dedupeKey: `content_gate:${gate.id}:${gate.status}`,
      itemId: gate.itemId,
      type: "fix_blocking_gate",
      priority: 1,
      title: `Исправить блокирующий gate ${gate.gateId}`,
      rationale: `Сохранён результат ${gate.status} (${gate.evaluatorVersion}) для версии ${gate.versionId} от ${gate.createdAt.toISOString()}.`,
      evidenceRefs: uniqueRefs([...gate.evidenceRefs, `content_gate_result:${gate.id}`]),
      data: {
        source: "content_gate_result", sourceId: gate.id, gateId: gate.gateId,
        status: gate.status, evaluatorVersion: gate.evaluatorVersion,
        versionId: gate.versionId, observedAt: gate.createdAt.toISOString(),
      },
    });
  }
  for (const publication of evidence.publications) {
    if (publication.status === "failed") {
      recommendations.push({
        dedupeKey: `publication:${publication.id}:failed`,
        itemId: publication.itemId,
        type: "publication_failure",
        priority: 1,
        title: "Разобрать сбой публикации",
        rationale: `Публикация ${publication.id} (${publication.operation}, версия ${publication.versionId}) имеет status=failed${publication.error ? `: ${publication.error}` : "; причина в БД не сохранена"}.`,
        evidenceRefs: [`publication:${publication.id}`],
        data: {
          source: "publication", sourceId: publication.id, operation: publication.operation,
          versionId: publication.versionId, status: publication.status,
          observedAt: publication.updatedAt.toISOString(),
        },
      });
    } else if (publication.status === "published") {
      recommendations.push({
        dedupeKey: `publication:${publication.id}:verification`,
        itemId: publication.itemId,
        type: "publication_verification",
        priority: 2,
        title: "Проверить живую публикацию",
        rationale: publication.liveVerifiedAt
          ? `Последняя проверка live-версии ${publication.versionId}: ${publication.liveVerifiedAt.toISOString()}; срок проверки истёк.`
          : `Публикация ${publication.id} имеет status=published, но liveVerifiedAt отсутствует.`,
        evidenceRefs: [`publication:${publication.id}`],
        data: {
          source: "publication", sourceId: publication.id, operation: publication.operation,
          versionId: publication.versionId, status: publication.status,
          liveVerifiedAt: publication.liveVerifiedAt?.toISOString() ?? null,
          observedAt: publication.updatedAt.toISOString(),
        },
      });
      if (publication.publishedAt && publication.publishedAt < refreshBefore) {
        const ageDays = Math.floor((now.getTime() - publication.publishedAt.getTime()) / 86_400_000);
        const verificationAgeDays = publication.liveVerifiedAt
          ? Math.floor((now.getTime() - publication.liveVerifiedAt.getTime()) / 86_400_000)
          : null;
        const refreshScore = scoreRefreshCandidate({
          ageDays,
          verificationAgeDays,
          blockingGateFailures: gateFailuresByItem.get(publication.itemId) ?? 0,
          factIssues: 0,
          recentRefreshes: 0,
          positionDrop: null,
        });
        if (ageDays >= 180 || refreshScore.score >= 45) {
          recommendations.push({
            dedupeKey: `refresh_candidate:${publication.itemId}:${publication.versionId}`,
            itemId: publication.itemId,
            type: "refresh_candidate",
            priority: refreshScore.priority,
            title: "Проверить необходимость обновления live-версии",
            rationale: `Live-версия ${publication.versionId} опубликована ${ageDays} дней назад; refresh score ${refreshScore.score}/100 (${refreshScore.reasons.join(", ") || "только возраст"}). Нужен review актуальности, а не автоматическая перепубликация.`,
            evidenceRefs: [`publication:${publication.id}`],
            data: {
              source: "publication", sourceId: publication.id, operation: publication.operation,
              versionId: publication.versionId, status: publication.status,
              publishedAt: publication.publishedAt.toISOString(),
              observedAt: publication.updatedAt.toISOString(),
              refreshScore,
            },
          });
        }
      }
    }
  }
  const findingGroups = new Map<string, GrowthFindingEvidence[]>();
  for (const finding of evidence.findings) {
    const key = `${finding.ruleId}\u0000${finding.url ?? ""}`;
    const group = findingGroups.get(key);
    if (group) group.push(finding);
    else findingGroups.set(key, [finding]);
  }
  for (const group of findingGroups.values()) {
    const sorted = [...group].sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime() || left.id.localeCompare(right.id));
    const latest = sorted[0]!;
    recommendations.push({
      dedupeKey: `finding:${latest.ruleId}:${latest.url ?? "project"}`,
      type: "audit_finding",
      priority: latest.severity === "critical" ? 1 : 2,
      title: `Разобрать audit finding ${latest.ruleId}`,
      rationale: `Сохранено finding ${latest.id} (${latest.severity})${latest.url ? ` для ${latest.url}` : ""}; в текущем срезе ${group.length} шт.`,
      evidenceRefs: uniqueRefs(sorted.flatMap((finding) => [...finding.evidenceRefs, `finding:${finding.id}`]).slice(0, 30)),
      data: {
        source: "finding", sourceId: latest.id, ruleId: latest.ruleId,
        url: latest.url, severity: latest.severity, count: group.length,
        observedAt: latest.createdAt.toISOString(),
      },
    });
  }
  return recommendations.sort((left, right) => left.priority - right.priority
    || String(left.data.observedAt ?? "").localeCompare(String(right.data.observedAt ?? "")) * -1
    || left.dedupeKey.localeCompare(right.dedupeKey));
}

export function createGrowthAdviceHandler(
  store: DomainStore,
  options: GrowthToolsHandlerOptions,
): JobHandler {
  return {
    id: "growth_advice",
    kinds: ["growth_advice"],
    async handle(ctx): Promise<HandlerResult> {
      requireServiceLane(ctx, "growth_advice");
      const payload = parsePayload("growth_advice", growthAdviceSchema, ctx.job.payload);
      const now = (options.now ?? (() => new Date()))();
      const expiresAt = new Date(now.getTime() + payload.expiresInDays * 86_400_000);
      const report = await options.contentStore.withRun(ctx.job.runId, async (context) => {
        requireProject(context, payload.projectId, "growth_advice");
        const evidence = await options.repository.readEvidence(context, {
          projectId: payload.projectId,
          now,
          lookbackDays: payload.lookbackDays,
          stalePublicationDays: payload.lookbackDays,
        });
        assertEvidenceScope(context, evidence, "growth_advice");
        const all = buildGrowthRecommendations(evidence, { now });
        const recommendations = all.slice(0, payload.maxRecommendations);
        const saved = await options.repository.saveRecommendations(context, {
          projectId: payload.projectId, now, expiresAt, recommendations,
        });
        const sourceTruncated = Object.values(evidence.truncated).some(Boolean);
        const recommendationTruncated = all.length > recommendations.length;
        return {
          status: sourceTruncated || recommendationTruncated ? "partial" : "done",
          projectId: payload.projectId,
          generatedAt: now.toISOString(),
          expiresAt: expiresAt.toISOString(),
          lookbackDays: payload.lookbackDays,
          stalePublicationDays: payload.lookbackDays,
          evidenceCounts: {
            gateFailures: evidence.gates.length,
            publications: evidence.publications.length,
            findings: evidence.findings.length,
          },
          sourceTruncated: evidence.truncated,
          recommendationTruncated,
          candidateCount: all.length,
          persisted: saved.recommendations,
          created: saved.created,
          updated: saved.updated,
          reused: saved.reused,
          notes: [
            "Рекомендации построены только из сохранённых в БД gate results, publications и findings.",
            "Stale publication означает отсутствие liveVerifiedAt или проверку старше lookbackDays; это не проверка внешнего сайта.",
            "Контент, версии, публикации и credits не изменяются; LLM-совет и внешние API не вызываются.",
          ],
        };
      });
      await store.updateRunManifest(ctx.job.runId, { growthAdvice: report });
      return { completeness: report.status === "done" ? 1 : 0.5 };
    },
  };
}

export function createGrowthToolsHandlers(
  store: DomainStore,
  options: GrowthToolsHandlerOptions,
): JobHandler[] {
  return [
    createNearDuplicateAuditHandler(store, options),
    createImageCoverHandler(store, options),
    createGrowthAdviceHandler(store, options),
  ];
}
