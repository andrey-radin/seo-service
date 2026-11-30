import type { ContentArticle, ContentSource } from "./contracts";
import { articlePlainText, auditNearDuplicate, normalizeContentText, type DuplicateCandidate, type NearDuplicateMatch } from "./duplicates";

export const GATE_EVALUATOR_VERSION = "content-gates.v1";
export const GATE_IDS = [
  "ownership",
  "url_uniqueness",
  "structure",
  "body_hygiene",
  "facts_evidence",
  "sources_links",
  "duplicates",
  "internal_links",
  "images",
  "geo_aeo",
  "expertise_eeat",
  "release_preflight",
] as const;
export type ContentGateId = (typeof GATE_IDS)[number];
export type GateStatus = "pass" | "fail" | "warn" | "skip" | "error";

export interface ContentGateResult {
  gateId: ContentGateId;
  status: GateStatus;
  blocking: boolean;
  evaluatorVersion: string;
  details: Record<string, unknown>;
  evidenceRefs: string[];
}

export interface ContentAssetSummary {
  id: string;
  kind: "cover" | "inline";
  alt: string | null;
  license: string | null;
  mimeType: string | null;
  width: number | null;
  height: number | null;
  status: "ready" | "missing" | "invalid";
}

export interface ContentGateContext {
  article: ContentArticle;
  sources: readonly ContentSource[];
  verifiedSourceIds: readonly string[];
  targetWordCount: number;
  ownershipConflicts: readonly string[];
  urlConflicts: readonly string[];
  duplicateMatches: readonly NearDuplicateMatch[];
  cannibalizationConflicts?: readonly {
    keywordId: string;
    phrase: string;
    kind: "multi_url" | "ranking_switch" | "multi_target";
    severity: "critical" | "warning" | "info";
    urls: readonly string[];
    dates: readonly string[];
    engine: string | null;
    region: string | null;
    device: string | null;
    detail: string;
  }[];
  assets: readonly ContentAssetSummary[];
  internalLinkPlan?: {
    pageCount: number;
    internalLinkCount: number;
    recommendations: readonly {
      from: string;
      to: string;
      anchor: string;
      reason: "orphan" | "conflict_target";
      fromEquity: number;
      toEquity: number;
    }[];
  };
  author?: { name: string; role?: string; profileUrl?: string };
  lastmod?: string;
  normativeSourceIds?: readonly string[];
  releaseReady: boolean;
}

function result(
  gateId: ContentGateId,
  status: GateStatus,
  blocking: boolean,
  details: Record<string, unknown> = {},
  evidenceRefs: string[] = [],
): ContentGateResult {
  return { gateId, status, blocking, evaluatorVersion: GATE_EVALUATOR_VERSION, details, evidenceRefs };
}

export function extractCheckableClaims(article: ContentArticle): string[] {
  // Заголовки и метаданные не являются утверждениями: год в H1/FAQ-вопросе
  // не требует доказательства. Проверяем только фактические предложения тела.
  const text = [
    article.intro,
    ...article.sections.flatMap((section) => [...section.paragraphs, ...section.bullets]),
    ...article.faq.map((item) => item.answer),
  ].join("\n");
  return text
    .split(/(?<=[.!?])\s+|\n+/u)
    .map((claim) => claim.trim())
    .filter((claim) => claim.length >= 8)
    .filter((claim) => /\d/u.test(claim) || /\b(?:цена|стоимость|процент|больше|меньше|лучше|хуже|единственный|гарантир)\b/iu.test(claim));
}

const CLAIM_STOP_WORDS = new Set([
  "а", "и", "в", "во", "на", "не", "но", "по", "с", "со", "к", "из", "за", "для", "что", "это", "как",
]);

function claimSupportedByExcerpt(claim: string, excerpt: string): boolean {
  const claimNumbers = claim.toLocaleLowerCase().match(/\d+(?:[.,]\d+)?/gu) ?? [];
  const excerptNumbers = new Set(excerpt.toLocaleLowerCase().match(/\d+(?:[.,]\d+)?/gu) ?? []);
  if (!claimNumbers.every((value) => excerptNumbers.has(value))) return false;

  const significantWords = (value: string) => normalizeContentText(value)
    .filter((word) => word.length > 2 && !CLAIM_STOP_WORDS.has(word));
  const claimWords = significantWords(claim);
  if (claimWords.length === 0) return false;
  const excerptWords = new Set(significantWords(excerpt));
  const covered = claimWords.filter((word) => excerptWords.has(word)).length;
  return covered / claimWords.length >= 0.65;
}

function tokenSequenceContained(haystack: string, needle: string): boolean {
  const words = normalizeContentText(haystack);
  const phrase = normalizeContentText(needle);
  if (phrase.length === 0 || phrase.length > words.length) return false;
  for (let index = 0; index <= words.length - phrase.length; index += 1) {
    if (phrase.every((word, offset) => words[index + offset] === word)) return true;
  }
  return false;
}

export function verifyArticleClaims(
  article: ContentArticle,
  sources: readonly ContentSource[],
  verifiedSourceIds: readonly string[],
): { claims: string[]; unsupported: string[]; unknownSources: string[]; staleSources: string[] } {
  const sourceById = new Map(sources.map((source) => [source.id, source]));
  const verified = new Set(verifiedSourceIds);
  const claims = extractCheckableClaims(article);
  const unsupported: string[] = [];
  const unknownSources = new Set<string>();
  const staleSources = new Set<string>();
  const now = Date.now();

  for (const citation of article.citations) {
    for (const sourceId of citation.sourceIds) {
      const source = sourceById.get(sourceId);
      if (!source || !verified.has(sourceId)) unknownSources.add(sourceId);
      if (source?.publishedAt && now - Date.parse(`${source.publishedAt}T00:00:00Z`) > 365 * 86_400_000) {
        staleSources.add(sourceId);
      }
    }
  }

  for (const claim of claims) {
    const supported = article.citations.some((citation) => {
      const claimMatches = tokenSequenceContained(citation.claim, claim)
        || tokenSequenceContained(claim, citation.claim);
      return claimMatches && citation.sourceIds.some((sourceId) => {
        const source = sourceById.get(sourceId);
        return Boolean(
          source
          && verified.has(sourceId)
          && claimSupportedByExcerpt(citation.claim, source.excerpt),
        );
      });
    });
    if (!supported) unsupported.push(claim);
  }
  return {
    claims,
    unsupported,
    unknownSources: [...unknownSources],
    staleSources: [...staleSources],
  };
}

const DANGEROUS_HTML = /<\s*(?:script|iframe|object|embed|form|input|style|link|base)\b/iu;
const HIDDEN_TEXT = /(?:display\s*:\s*none|visibility\s*:\s*hidden|font-size\s*:\s*0)/iu;
const UNSAFE_URL = /(?:javascript\s*:|data\s*:\s*text\/html|vbscript\s*:)/iu;

export function evaluateContentGates(context: ContentGateContext): ContentGateResult[] {
  const { article, sources, verifiedSourceIds, assets } = context;
  const sourceById = new Map(sources.map((source) => [source.id, source]));
  const text = articlePlainText(article);
  const words = text.split(/\s+/u).filter(Boolean).length;
  const claims = verifyArticleClaims(article, sources, verifiedSourceIds);
  const citedSourceIds = new Set(article.citations.flatMap((citation) => citation.sourceIds));
  const duplicateSource: DuplicateCandidate = {
    id: "candidate",
    url: article.slug,
    title: article.title,
    mainText: text,
  };
  const duplicateMatches = context.duplicateMatches.length > 0
    ? context.duplicateMatches
    : auditNearDuplicate(duplicateSource, []);
  const hasInternalLink = /\]\(\s*\/[^)]*\)/u.test(text) || /href=["']\//iu.test(text);
  const cover = assets.find((asset) => asset.kind === "cover");
  const invalidAssets = assets.filter((asset) => asset.status !== "ready" || !asset.alt || !asset.license);
  const normativeSourceIds = (context.normativeSourceIds ?? []).filter((sourceId) => sourceById.has(sourceId));
  const expertiseMissing = [
    ...(!context.author?.name ? ["author_name"] : []),
    ...(!context.author?.role ? ["author_role"] : []),
    ...(!context.lastmod ? ["lastmod"] : []),
    ...(normativeSourceIds.length === 0 ? ["normative_sources"] : []),
  ];

  return [
    result(
      "ownership",
      context.ownershipConflicts.length === 0 ? "pass" : "fail",
      true,
      { conflicts: context.ownershipConflicts },
    ),
    result(
      "url_uniqueness",
      context.urlConflicts.length === 0 ? "pass" : "fail",
      true,
      { conflicts: context.urlConflicts, slug: article.slug },
    ),
    result(
      "structure",
      words >= context.targetWordCount * 0.85 && words <= context.targetWordCount * 1.15 ? "pass" : "warn",
      false,
      { words, targetWordCount: context.targetWordCount, sections: article.sections.length },
    ),
    result(
      "body_hygiene",
      DANGEROUS_HTML.test(text) || HIDDEN_TEXT.test(text) || UNSAFE_URL.test(text) ? "fail" : "pass",
      true,
      { dangerousHtml: DANGEROUS_HTML.test(text), hiddenText: HIDDEN_TEXT.test(text), unsafeUrl: UNSAFE_URL.test(text) },
    ),
    result(
      "facts_evidence",
      claims.unsupported.length === 0 && claims.unknownSources.length === 0 && claims.staleSources.length === 0 ? "pass" : "fail",
      true,
      claims,
      [...citedSourceIds],
    ),
    result(
      "sources_links",
      [...citedSourceIds].every((sourceId) => {
        const source = sourceById.get(sourceId);
        return Boolean(source && verifiedSourceIds.includes(sourceId));
      }) ? "pass" : "fail",
      true,
      { citedSources: [...citedSourceIds], verifiedSources: verifiedSourceIds },
      [...citedSourceIds],
    ),
    result(
      "duplicates",
      duplicateMatches.length === 0 && (context.cannibalizationConflicts?.length ?? 0) === 0 ? "pass" : "fail",
      true,
      { matches: duplicateMatches, cannibalizationConflicts: context.cannibalizationConflicts ?? [] },
    ),
    result(
      "internal_links",
      hasInternalLink && Boolean(article.cta) ? "pass" : "warn",
      false,
      { hasInternalLink, hasCta: Boolean(article.cta), internalLinkPlan: context.internalLinkPlan ?? null },
    ),
    result(
      "images",
      !cover || invalidAssets.length === 0 ? (cover ? "pass" : "warn") : "warn",
      false,
      { hasCover: Boolean(cover), invalidAssets },
    ),
    result(
      "geo_aeo",
      article.intro.length > 0 && article.faq.length > 0 ? "pass" : "warn",
      false,
      { answerFirst: article.intro.length > 0, faqItems: article.faq.length },
    ),
    result(
      "expertise_eeat",
      expertiseMissing.length === 0 ? "pass" : "warn",
      false,
      {
        missing: expertiseMissing,
        author: context.author ?? null,
        lastmod: context.lastmod ?? null,
        normativeSourceIds,
        words,
        targetWordCount: context.targetWordCount,
        faqItems: article.faq.length,
      },
      normativeSourceIds,
    ),
    result(
      "release_preflight",
      context.releaseReady ? "pass" : "skip",
      false,
      { releaseReady: context.releaseReady },
    ),
  ];
}

export function hasBlockingGateFailure(gates: readonly ContentGateResult[]): boolean {
  return gates.some((gate) => gate.blocking && (gate.status === "fail" || gate.status === "error"));
}
