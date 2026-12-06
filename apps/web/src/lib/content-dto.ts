import type { listContentSchedules, getContentDetail, listContentItems, listPublications } from "@seo/db";
import type {
  listContentCredentialChoices,
  listContentPublicationTargets,
} from "./content-publication-targets";
import type {
  ContentDetailView,
  ContentGateView,
  ContentItemView,
  ContentReviewView,
  ContentScheduleView,
  ContentSourceView,
  ContentVersionView,
  CredentialChoice,
  PublicationTargetView,
  PublicationView,
} from "./content-view";

type ContentItemRow = Awaited<ReturnType<typeof listContentItems>>[number];
type ContentScheduleRow = Awaited<ReturnType<typeof listContentSchedules>>[number];
type ContentDetailData = Awaited<ReturnType<typeof getContentDetail>>;
type ContentReviewRow = ContentDetailData["reviews"][number];
type PublicationRow = Awaited<ReturnType<typeof listPublications>>[number];
type PublicationTargetRow = Awaited<ReturnType<typeof listContentPublicationTargets>>[number];
type CredentialChoiceRow = Awaited<ReturnType<typeof listContentCredentialChoices>>[number];

export function contentVersionTitle(content: unknown): string | null {
  const record = content !== null && typeof content === "object" && !Array.isArray(content)
    ? content as Record<string, unknown>
    : null;
  for (const key of ["title", "topic"]) {
    const value = record?.[key];
    if (typeof value === "string" && value.trim().length > 0) return value.trim().slice(0, 300);
  }
  return null;
}

export function contentItemView(
  item: ContentItemRow,
  title: string | null = null,
  geoScore: number | null = null,
): ContentItemView {
  return {
    id: item.id,
    projectId: item.projectId,
    slug: item.slug,
    title,
    geoScore,
    primaryUrl: item.primaryUrl,
    language: item.language,
    status: item.status,
    revision: item.revision,
    draftVersionId: item.draftVersionId,
    liveVersionId: item.liveVersionId,
    updatedAt: item.updatedAt.toISOString(),
  };
}

export function contentScheduleView(schedule: ContentScheduleRow): ContentScheduleView {
  return {
    id: schedule.id,
    projectId: schedule.projectId,
    itemId: schedule.itemId,
    kind: schedule.kind,
    cron: schedule.cron,
    timezone: schedule.timezone,
    status: schedule.status,
    nextRunAt: schedule.nextRunAt.toISOString(),
    lastRunAt: schedule.lastRunAt?.toISOString() ?? null,
    createdAt: schedule.createdAt.toISOString(),
    updatedAt: schedule.updatedAt.toISOString(),
  };
}

export function publicationTargetView(target: PublicationTargetRow): PublicationTargetView {
  return {
    id: target.id,
    name: target.name,
    adapter: target.adapter,
    repository: target.repository,
    baseBranch: target.baseBranch,
    contentPath: target.contentPath,
    liveUrl: target.liveUrl,
    credentialId: target.credentialId,
    enabled: target.enabled,
  };
}

export function credentialChoiceView(credential: CredentialChoiceRow): CredentialChoice {
  return {
    id: credential.id,
    provider: credential.provider,
    scope: credential.scope,
    kind: credential.kind,
    status: credential.status,
    projectId: credential.projectId,
  };
}

function safeProviderError(error: string | null): string | null {
  if (!error) return null;
  return error
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]{8,}|github_pat_[A-Za-z0-9_]{8,})\b/g, "[redacted]")
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, "Bearer [redacted]");
}

export function publicationView(publication: PublicationRow): PublicationView {
  return {
    id: publication.id,
    targetId: publication.targetId,
    versionId: publication.versionId,
    operation: publication.operation,
    status: publication.status,
    prUrl: publication.prUrl,
    liveVerifiedAt: publication.liveVerifiedAt?.toISOString() ?? null,
    error: safeProviderError(publication.error),
    createdAt: publication.createdAt.toISOString(),
  };
}

export function contentReviewView(review: ContentReviewRow): ContentReviewView {
  return {
    id: review.id,
    versionId: review.versionId,
    reviewerId: review.reviewerId,
    decision: review.decision,
    comment: review.comment,
    createdAt: review.createdAt.toISOString(),
  };
}

export function contentDetailView(input: {
  content: ContentDetailData;
  publications: PublicationRow[];
  targets: PublicationTargetRow[];
  credentials: CredentialChoiceRow[];
}): ContentDetailView {
  const { content, publications, targets, credentials } = input;
  const versions: ContentVersionView[] = content.versions.map((version) => ({
    id: version.id,
    versionNo: version.versionNo,
    stage: version.stage,
    content: version.content,
    metadata: version.metadata,
    contentHash: version.contentHash,
    schemaVersion: version.schemaVersion,
    runId: version.runId,
    createdAt: version.createdAt.toISOString(),
  }));
  const gates: ContentGateView[] = content.gates.map((gate) => ({
    id: gate.id,
    versionId: gate.versionId,
    gateId: gate.gateId,
    status: gate.status,
    blocking: gate.blocking,
    details: gate.details,
    evidenceRefs: gate.evidenceRefs,
  }));
  const sources: ContentSourceView[] = content.sources.map((source) => ({
    id: source.id,
    title: source.title,
    url: source.url,
    excerpt: source.excerpt,
    verificationStatus: source.verificationStatus,
    checkedAt: source.checkedAt?.toISOString() ?? null,
    failureReason: source.failureReason,
  }));
  const reviews: ContentReviewView[] = content.reviews.map(contentReviewView);
  return {
    item: contentItemView(content.item),
    versions,
    gates,
    sources,
    reviews,
    publications: publications.map(publicationView),
    targets: targets.map(publicationTargetView),
    credentials: credentials.map(credentialChoiceView),
  };
}
