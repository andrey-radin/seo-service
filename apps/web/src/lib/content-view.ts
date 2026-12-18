import { REQUIRED_BLOCKING_GATE_IDS } from "@seo/shared/contracts/content";

export interface ContentItemView {
  id: string;
  projectId: string;
  slug: string;
  title: string | null;
  /** Оценка цитируемости для ИИ 0–100 (самая свежая оценённая версия). */
  geoScore: number | null;
  primaryUrl: string | null;
  language: string;
  status: string;
  revision: number;
  draftVersionId: string | null;
  liveVersionId: string | null;
  updatedAt: string;
}

export interface ContentScheduleView {
  id: string;
  projectId: string;
  itemId: string | null;
  kind: "content_produce" | "content_release" | "monitoring" | "neuro_monitoring" | "digest_weekly";
  cron: string;
  timezone: string;
  status: "active" | "paused" | "disabled";
  nextRunAt: string;
  lastRunAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ContentVersionView {
  id: string;
  versionNo: number;
  stage: string;
  content: unknown;
  metadata: Record<string, unknown>;
  contentHash: string;
  schemaVersion: string;
  runId: string | null;
  createdAt: string;
}

export interface ContentGateView {
  id: string;
  versionId: string;
  gateId: string;
  status: string;
  blocking: boolean;
  details: Record<string, unknown>;
  evidenceRefs: string[];
}

export interface ContentSourceView {
  id: string;
  title: string;
  url: string;
  excerpt: string;
  verificationStatus: string;
  checkedAt: string | null;
  failureReason: string | null;
}

export interface ContentReviewView {
  id: string;
  versionId: string;
  reviewerId: string;
  decision: string;
  comment: string | null;
  createdAt: string;
}

export interface PublicationView {
  id: string;
  targetId: string;
  versionId: string;
  operation: string;
  status: string;
  prUrl: string | null;
  liveVerifiedAt: string | null;
  error: string | null;
  createdAt: string;
}

export interface PublicationTargetView {
  id: string;
  name: string;
  adapter: string;
  repository: string;
  baseBranch: string;
  contentPath: string;
  liveUrl: string;
  credentialId: string;
  enabled: boolean;
}

export interface CredentialChoice {
  id: string;
  provider: string;
  scope: string;
  kind: string;
  status: string;
  projectId: string | null;
}

export interface ContentDetailView {
  item: ContentItemView;
  versions: ContentVersionView[];
  gates: ContentGateView[];
  sources: ContentSourceView[];
  reviews: ContentReviewView[];
  publications: PublicationView[];
  targets: PublicationTargetView[];
  credentials: CredentialChoice[];
}

export function jsonData(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

export const CONTENT_STATUS_LABELS: Record<string, string> = {
  planned: "запланирована",
  reserved: "зарезервирована",
  briefed: "бриф готов",
  drafting: "пишется",
  draft: "черновик",
  fact_check: "проверка фактов",
  review: "ожидает ревью",
  approved: "утверждена",
  publishing: "публикуется",
  published: "опубликована",
  blocked: "заблокирована",
  rejected: "отклонена",
  failed: "ошибка",
  archived: "архив",
  rolled_back: "откачена",
};

export const CONTENT_STATUS_GUIDANCE: Record<string, string> = {
  planned: "План сохранён, но производство ещё не запущено.",
  reserved: "Запуск зарезервирован. В режиме «только план» производство нужно запустить отдельно.",
  briefed: "SERP-бриф сохранён; генерация статьи ещё не завершена.",
  drafting: "Worker создаёт черновик. Ручное решение пока недоступно.",
  draft: "Черновик сохранён; далее нужны редактура и проверка фактов.",
  fact_check: "Идёт проверка источников и quality gates, ревью ещё недоступно.",
  review: "Worker завершил проверку. Нужно решение человека по точной текущей версии.",
  approved: "Точная версия утверждена, но ещё не опубликована: нужен отдельный релиз и live-проверка.",
  publishing: "Идёт создание PR и проверка живой страницы. Открытый PR не означает публикацию.",
  published: "Публикация подтверждена проверкой живой страницы.",
  blocked: "Preflight или обязательный quality gate остановил работу. Одобрение и релиз недоступны до новой версии.",
  rejected: "Человек отклонил версию. Для продолжения запустите производство или refresh с новой причиной.",
  failed: "Произошла техническая ошибка. Проверьте связанный запуск; refresh доступен после исправления причины.",
  archived: "Статья снята с активной работы и не может быть опубликована в этом состоянии.",
  rolled_back: "Live-версия переключена на ранее проверенный снимок через отдельный PR.",
};

export const PUBLICATION_STATUS_LABELS: Record<string, string> = {
  planned: "запланирована",
  publishing: "создаётся PR",
  pr_open: "PR открыт, ожидает merge/deploy",
  verifying: "проверяется живая страница",
  published: "live подтверждён",
  failed: "ошибка релиза",
  rolled_back: "откат подтверждён",
};

export function contentStatusClass(status: string): string {
  if (["approved", "published"].includes(status)) return "bg-emerald-500/10 text-emerald-300";
  if (["review"].includes(status)) return "bg-amber-500/10 text-amber-300";
  if (["publishing"].includes(status)) return "bg-blue-500/10 text-blue-300";
  if (["blocked", "rejected", "failed"].includes(status)) return "bg-red-500/10 text-red-300";
  if (["rolled_back"].includes(status)) return "bg-violet-500/10 text-violet-300";
  if (["reserved", "briefed", "drafting", "draft", "fact_check"].includes(status)) return "bg-sky-500/10 text-sky-300";
  return "bg-muted text-foreground/80";
}

const REQUIRED_GATE_ID_SET = new Set<string>(REQUIRED_BLOCKING_GATE_IDS);

export function isBlockingContentGate(gate: Pick<ContentGateView, "gateId" | "blocking">): boolean {
  return REQUIRED_GATE_ID_SET.has(gate.gateId) || gate.blocking;
}

export function gatesReadyForApproval(gates: ContentGateView[]): boolean {
  const byId = new Map(gates.map((gate) => [gate.gateId, gate]));
  const requiredPassed = REQUIRED_BLOCKING_GATE_IDS.every((gateId) => {
    const gate = byId.get(gateId);
    return gate?.status === "pass";
  });
  const noOtherBlockingFailure = gates.every((gate) => !isBlockingContentGate(gate) || gate.status === "pass");
  return requiredPassed && noOtherBlockingFailure;
}

export function eligibleRollbackVersions(detail: ContentDetailView, targetId: string): ContentVersionView[] {
  if (!targetId) return [];
  return detail.versions.filter((version) =>
    version.id !== detail.item.liveVersionId
    && version.stage === "fact_checked"
    && detail.publications.some((publication) =>
      publication.targetId === targetId
      && publication.versionId === version.id
      && ["published", "rolled_back"].includes(publication.status)
      && publication.liveVerifiedAt !== null,
    ),
  );
}

export function formatDate(value: string | null): string {
  if (!value) return "—";
  return new Date(value).toLocaleString("ru-RU", { dateStyle: "short", timeStyle: "short" });
}
