"use client";

import Link from "next/link";
import type { Route } from "next";
import EmptyState from "@/components/empty-state";
import { useEffect, useState } from "react";
import {
  CONTENT_STATUS_GUIDANCE,
  CONTENT_STATUS_LABELS,
  PUBLICATION_STATUS_LABELS,
  contentStatusClass,
  eligibleRollbackVersions,
  formatDate,
  gatesReadyForApproval,
  isBlockingContentGate,
  jsonData,
  type ContentDetailView,
  type CredentialChoice,
  type PublicationTargetView,
} from "@/lib/content-view";
import { Card } from "@/components/ui/card";
import { useFeedback } from "@/components/ui/feedback";

const inputClass = "mt-1 w-full rounded-lg border border-border px-3 py-2 disabled:bg-muted";
const primaryClass = "rounded-md bg-emerald-600 px-3 py-2 text-sm text-white hover:bg-emerald-500 disabled:opacity-50";
const secondaryClass = "rounded-lg border border-border px-3 py-2 text-sm text-foreground/80 hover:bg-muted disabled:opacity-50";
const cardClass = "rounded-lg border border-border bg-card p-4";

interface TargetForm {
  name: string;
  repository: string;
  baseBranch: string;
  contentPath: string;
  liveUrl: string;
  credentialId: string;
}

function Empty({ children }: { children: React.ReactNode }) {
  return <EmptyState>{children}</EmptyState>;
}

interface GeoCitabilityView {
  score: number;
  hints: string[];
  breakdown: Record<string, { points: number; max: number; detail: string }>;
}

const GEO_SIGNAL_LABELS: Record<string, string> = {
  intro_answer: "Ответ-first вводный абзац",
  structure: "Структура разделов",
  citable_blocks: "Цитируемые блоки (списки, FAQ)",
  citations: "Цитаты источников",
  freshness: "Свежесть (lastmod)",
  meta: "Мета title/description",
  length: "Объём статьи",
};

function geoCitabilityOf(metadata: Record<string, unknown>): GeoCitabilityView | null {
  const value = metadata.geoCitability;
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.score !== "number") return null;
  const breakdown = (record.breakdown !== null && typeof record.breakdown === "object" && !Array.isArray(record.breakdown)
    ? record.breakdown
    : {}) as GeoCitabilityView["breakdown"];
  return {
    score: Math.round(record.score),
    hints: Array.isArray(record.hints) ? record.hints.filter((h): h is string => typeof h === "string") : [],
    breakdown,
  };
}

function GeoCitabilityBlock({ value }: { value: GeoCitabilityView }) {
  const tone = value.score >= 75 ? "text-success" : value.score >= 50 ? "text-warning" : "text-danger";
  return (
    <Card className="mt-2 rounded-lg border border-border bg-muted p-2.5">
      <p className="text-xs font-medium text-foreground/80">
        Цитируемость для ИИ: <span className={tone}>{value.score}/100</span>
      </p>
      <ul className="mt-1.5 space-y-0.5">
        {Object.entries(value.breakdown).map(([key, signal]) => (
          <li key={key} className="flex justify-between gap-3 text-[11px] text-muted-foreground">
            <span>{GEO_SIGNAL_LABELS[key] ?? key}</span>
            <span className="shrink-0">{signal.points}/{signal.max} · {signal.detail}</span>
          </li>
        ))}
      </ul>
      {value.hints.length > 0 && (
        <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-[11px] text-muted-foreground">
          {value.hints.slice(0, 4).map((hint) => <li key={hint}>{hint}</li>)}
        </ul>
      )}
    </Card>
  );
}

function emptyTargetForm(credentials: CredentialChoice[]): TargetForm {
  return {
    name: "",
    repository: "",
    baseBranch: "main",
    contentPath: "content/articles",
    liveUrl: "",
    credentialId: credentials[0]?.id ?? "",
  };
}

export default function ContentDetail({ projectId, initialDetail, currentUserId }: {
  projectId: string;
  initialDetail: ContentDetailView;
  currentUserId: string;
}) {
  const feedback = useFeedback();
  const [detail, setDetail] = useState(initialDetail);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [comment, setComment] = useState("");
  const [operation, setOperation] = useState<"publish" | "rollback">("publish");
  const [targetId, setTargetId] = useState(initialDetail.targets.find((target) => target.enabled)?.id ?? "");
  const [rollbackVersionId, setRollbackVersionId] = useState("");
  const [editingTargetId, setEditingTargetId] = useState<string | null>(null);
  const [targetForm, setTargetForm] = useState<TargetForm>(() => emptyTargetForm(initialDetail.credentials));

  useEffect(() => {
    setDetail(initialDetail);
  }, [initialDetail]);

  const { item } = detail;
  const currentVersion = detail.versions.find((version) => version.id === item.draftVersionId);
  const canReview = item.status === "review" && currentVersion?.stage === "fact_checked";
  const approvalGatesReady = gatesReadyForApproval(detail.gates);
  const enabledTargets = detail.targets.filter((target) => target.enabled);
  const canPublish = item.status === "approved"
    && currentVersion?.stage === "fact_checked"
    && currentVersion.schemaVersion === "content-article.v1";
  const rollbackVersions = eligibleRollbackVersions(detail, targetId);
  const canRollback = item.status === "published" && rollbackVersions.length > 0;
  const activePublications = detail.publications.filter((publication) => ["publishing", "pr_open", "verifying"].includes(publication.status));

  async function request(url: string, method: string, body?: unknown, key = "action") {
    setPending(key);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(url, {
        method,
        headers: body === undefined ? undefined : { "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const data = await response.json().catch(() => ({})) as { error?: string; issues?: string[]; runId?: string };
      if (!response.ok) throw new Error([data.error, ...(data.issues ?? [])].filter(Boolean).join(". "));
      return data;
    } finally {
      setPending(null);
    }
  }

  async function reloadDetail() {
    const response = await fetch(`/api/projects/${projectId}/content/${item.id}`, { cache: "no-store" });
    const data = await response.json() as ContentDetailView & { error?: string };
    if (!response.ok) throw new Error(data.error ?? "Не удалось обновить статью");
    setDetail(data);
    const nextTargetId = data.targets.some((target) => target.id === targetId && target.enabled)
      ? targetId
      : data.targets.find((target) => target.enabled)?.id ?? "";
    setTargetId(nextTargetId);
    setRollbackVersionId((current) => eligibleRollbackVersions(data, nextTargetId).some((version) => version.id === current) ? current : "");
    if (editingTargetId && !data.targets.some((target) => target.id === editingTargetId)) resetTargetForm();
  }

  async function refreshDetail() {
    try {
      await reloadDetail();
      setNotice("Данные статьи обновлены.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Ошибка сети");
    }
  }

  async function review(decision: "approve" | "reject" | "request_changes") {
    try {
      await request(`/api/projects/${projectId}/content/${item.id}/review`, "POST", {
        versionId: currentVersion?.id,
        decision,
        ...(comment.trim() ? { comment } : {}),
      }, decision);
      setComment("");
      setNotice("Решение сохранено для точной версии.");
      await reloadDetail();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Ошибка сети");
    }
  }

  async function release() {
    const versionId = operation === "publish" ? currentVersion?.id : rollbackVersionId;
    try {
      const data = await request(`/api/projects/${projectId}/content/${item.id}/release`, "POST", {
        operation,
        targetId,
        versionId,
      }, "release");
      const runLabel = data.runId ? `Запуск ${data.runId}` : "Запуск";
      setNotice(`${runLabel} поставлен в очередь. Это ещё не публикация: worker создаст PR, а статус published появится только после проверки живой страницы.`);
      await reloadDetail();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Ошибка сети");
    }
  }

  async function toggleTarget(target: PublicationTargetView) {
    try {
      await request(`/api/projects/${projectId}/content/publication-targets/${target.id}`, "PATCH", {
        enabled: !target.enabled,
      }, `target:${target.id}`);
      setNotice(target.enabled ? "Цель отключена." : "Цель включена после проверки учётной записи.");
      await reloadDetail();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Ошибка сети");
    }
  }

  async function deleteTarget(target: PublicationTargetView) {
    const confirmed = await feedback.confirm({
      title: `Отключить цель «${target.name}»?`,
      description: "Цель будет удалена из активных; история публикаций сохранится.",
      confirmLabel: "Отключить",
      tone: "danger",
    });
    if (!confirmed) return;
    try {
      await request(`/api/projects/${projectId}/content/publication-targets/${target.id}`, "DELETE", undefined, `target:${target.id}`);
      if (editingTargetId === target.id) resetTargetForm();
      feedback.toast("Цель отключена", "success");
      await reloadDetail();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Ошибка сети");
    }
  }

  function editTarget(target: PublicationTargetView) {
    setEditingTargetId(target.id);
    setTargetForm({
      name: target.name,
      repository: target.repository,
      baseBranch: target.baseBranch,
      contentPath: target.contentPath,
      liveUrl: target.liveUrl,
      credentialId: target.credentialId,
    });
    setError(null);
    setNotice(null);
  }

  function resetTargetForm() {
    setEditingTargetId(null);
    setTargetForm(emptyTargetForm(detail.credentials));
  }

  async function saveTarget(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    try {
      await request(
        `/api/projects/${projectId}/content/publication-targets${editingTargetId ? `/${editingTargetId}` : ""}`,
        editingTargetId ? "PATCH" : "POST",
        { ...targetForm, adapter: "github_pr" },
        editingTargetId ? `target:${editingTargetId}` : "target:create",
      );
      setNotice(editingTargetId ? "Цель публикации обновлена." : "Цель публикации создана.");
      resetTargetForm();
      await reloadDetail();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Ошибка сети");
    }
  }

  return (
    <div className="mt-5 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-foreground">{item.slug}</h2>
          <p className="mt-1 text-xs text-muted-foreground">Ревизия {item.revision} · обновлена {formatDate(item.updatedAt)}</p>
        </div>
        <div className="flex items-center gap-2">
          <span className={`rounded-full px-3 py-1 text-sm ${contentStatusClass(item.status)}`}>{CONTENT_STATUS_LABELS[item.status] ?? item.status}</span>
          <button type="button" className={secondaryClass} disabled={pending !== null} onClick={() => void refreshDetail()}>Обновить</button>
        </div>
      </div>
      <Card className="rounded-lg border border-border bg-muted px-3 py-2 text-sm text-foreground/80">
        {CONTENT_STATUS_GUIDANCE[item.status] ?? "Состояние требует проверки."}
        {item.status === "blocked" && detail.gates.some((gate) => isBlockingContentGate(gate) && gate.status !== "pass") && (
          <p className="mt-1 text-xs text-danger">Блокирующие проверки: {detail.gates.filter((gate) => isBlockingContentGate(gate) && gate.status !== "pass").map((gate) => `${gate.gateId} (${gate.status})`).join(", ")}.</p>
        )}
        {item.status === "failed" && detail.publications.find((publication) => publication.status === "failed")?.error && (
          <p className="mt-1 text-xs text-danger">Последняя ошибка релиза: {detail.publications.find((publication) => publication.status === "failed")?.error}</p>
        )}
      </Card>
      <p className="rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-sm text-warning">
        Публикация создаёт отдельную ветку и pull request, а не push в основную ветку. PR нужно слить и развернуть внешним процессом; статус «published» появляется только после проверки живой страницы.
      </p>
      {error && <p role="alert" className="rounded-md bg-danger/10 px-3 py-2 text-sm text-danger">{error}</p>}
      {notice && <p role="status" className="rounded-md bg-success/10 px-3 py-2 text-sm text-success">{notice}</p>}

      <section className={cardClass}>
        <h3 className="font-medium text-foreground">Неизменяемые версии</h3>
        <p className="mt-1 text-xs text-muted-foreground">Версии не редактируются: новая генерация создаёт новую запись. Одобряется только текущая fact_checked-версия.</p>
        {detail.versions.length === 0 ? <div className="mt-3"><Empty>Версий пока нет.</Empty></div> : (
          <div className="mt-3 space-y-2">
            {detail.versions.map((version) => (
              <details key={version.id} className="rounded-lg border border-border" open={version.id === item.draftVersionId}>
                <summary className="cursor-pointer px-3 py-2 text-sm">
                  <span className="font-medium text-foreground/90">Версия {version.versionNo} · {version.stage}</span>
                  {version.id === item.draftVersionId && <span className="ml-2 rounded bg-success/10 px-2 py-0.5 text-xs text-success">текущая</span>}
                  {version.id === item.liveVersionId && <span className="ml-2 rounded bg-info/10 px-2 py-0.5 text-xs text-info">live</span>}
                  <span className="ml-2 text-xs text-muted-foreground">{formatDate(version.createdAt)}</span>
                </summary>
                <div className="border-t border-border px-3 py-2">
                  <p className="break-all font-mono text-[11px] text-muted-foreground">SHA-256: {version.contentHash}</p>
                  {version.runId && <Link href={`/runs/${version.runId}` as Route} className="text-xs text-success hover:underline">Запуск версии</Link>}
                  {(() => {
                    const geo = geoCitabilityOf(version.metadata);
                    return geo ? <GeoCitabilityBlock value={geo} /> : null;
                  })()}
                  <pre className="mt-2 max-h-80 overflow-auto rounded-md bg-muted p-3 text-xs text-foreground/80">{jsonData(version.content)}</pre>
                </div>
              </details>
            ))}
          </div>
        )}
      </section>

      <div className="grid gap-5 lg:grid-cols-2">
        <section className={cardClass}>
          <h3 className="font-medium text-foreground">Quality gates текущей версии</h3>
          {detail.gates.length === 0 ? <div className="mt-3"><Empty>Результаты проверок ещё не готовы.</Empty></div> : (
            <ul className="mt-3 divide-y divide-border">
              {detail.gates.map((gate) => (
                <li key={gate.id} className="py-2">
                  <div className="flex items-center justify-between gap-3 text-sm"><span className="font-medium text-foreground/80">{gate.gateId}</span><span className={gate.status === "pass" ? "text-success" : gate.status === "warn" || gate.status === "skip" ? "text-warning" : "text-danger"}>{gate.status}{isBlockingContentGate(gate) ? " · обязательный" : ""}</span></div>
                  {Object.keys(gate.details).length > 0 && <pre className="mt-1 max-h-24 overflow-auto text-[11px] text-muted-foreground">{jsonData(gate.details)}</pre>}
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className={cardClass}>
          <h3 className="font-medium text-foreground">Источники</h3>
          {detail.sources.length === 0 ? <div className="mt-3"><Empty>Источники не указаны.</Empty></div> : (
            <ul className="mt-3 divide-y divide-border">
              {detail.sources.map((source) => (
                <li key={source.id} className="py-2 text-sm">
                  <a href={source.url} target="_blank" rel="noreferrer" className="font-medium text-success hover:underline">{source.title}</a>
                  <p className="mt-1 text-xs text-muted-foreground">{source.excerpt}</p>
                  <p className="mt-1 text-xs text-muted-foreground">{source.verificationStatus} · проверен {formatDate(source.checkedAt)}{source.failureReason ? ` · ${source.failureReason}` : ""}</p>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <section className={cardClass}>
        <h3 className="font-medium text-foreground">Ручное ревью</h3>
        {currentVersion ? <p className="mt-1 text-xs text-muted-foreground">Точная версия: {currentVersion.id} · {currentVersion.stage}</p> : null}
        {!canReview && <p className="mt-2 text-sm text-muted-foreground">{item.status === "review" ? "Текущая версия ещё не прошла fact_check." : "Ревью доступно только в статусе «ожидает ревью»."}</p>}
        <label htmlFor="review-comment" className="mt-3 block text-sm font-medium text-foreground/80">Комментарий (обязателен для отклонения и правок)</label>
        <textarea id="review-comment" className={inputClass} rows={3} maxLength={4000} value={comment} onChange={(event) => setComment(event.target.value)} disabled={!canReview || pending !== null} />
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" className={primaryClass} disabled={!canReview || !approvalGatesReady || pending !== null} onClick={() => void review("approve")}>Утвердить точную версию</button>
          <button type="button" className={secondaryClass} disabled={!canReview || !comment.trim() || pending !== null} onClick={() => void review("request_changes")}>Запросить правки</button>
          <button type="button" className="rounded-md border border-danger/30 px-3 py-2 text-sm text-danger hover:bg-danger/10 disabled:opacity-50" disabled={!canReview || !comment.trim() || pending !== null} onClick={() => void review("reject")}>Отклонить</button>
        </div>
        {canReview && !approvalGatesReady && <p className="mt-2 text-xs text-danger">Утверждение заблокировано: все обязательные gates должны присутствовать и иметь статус pass.</p>}
        {detail.reviews.length > 0 && (
          <ul className="mt-4 divide-y divide-border border-t border-border pt-2">
            {detail.reviews.map((review) => <li key={review.id} className="py-2 text-sm"><span className="font-medium text-foreground/80">{review.decision}</span> · версия {review.versionId.slice(0, 8)} · {formatDate(review.createdAt)}{review.reviewerId === currentUserId ? " · вы" : ""}{review.comment ? <p className="mt-1 text-xs text-muted-foreground">{review.comment}</p> : null}</li>)}
          </ul>
        )}
      </section>

      <section className={cardClass}>
        <h3 className="font-medium text-foreground">Релиз и откат</h3>
        <p className="mt-1 text-xs text-muted-foreground">Релиз запускает отдельный content_release. Внешний эффект идемпотентен; живая страница проверяется после PR.</p>
        {activePublications.length > 0 && (
          <p className="mt-2 rounded-md bg-info/10 px-3 py-2 text-xs text-info">
            Активная публикация: {activePublications.map((publication) => PUBLICATION_STATUS_LABELS[publication.status] ?? publication.status).join(", ")}. До завершения новые релизы недоступны.
          </p>
        )}
        <div className="mt-3 grid gap-3 md:grid-cols-2">
          <div>
            <label htmlFor="release-operation" className="text-sm font-medium text-foreground/80">Операция</label>
            <select id="release-operation" className={inputClass} value={operation} onChange={(event) => setOperation(event.target.value as "publish" | "rollback")}><option value="publish">Опубликовать текущую утверждённую</option><option value="rollback">Откатить на предыдущую</option></select>
          </div>
          <div>
            <label htmlFor="release-target" className="text-sm font-medium text-foreground/80">Цель GitHub PR</label>
            <select id="release-target" className={inputClass} value={targetId} onChange={(event) => { setTargetId(event.target.value); setRollbackVersionId(""); }} disabled={enabledTargets.length === 0}><option value="">— выберите цель —</option>{enabledTargets.map((target) => <option key={target.id} value={target.id}>{target.name} · {target.repository}</option>)}</select>
            {enabledTargets.length === 0 && <p className="mt-1 text-xs text-warning">Сначала создайте и включите цель публикации.</p>}
          </div>
          {operation === "rollback" && (
            <div className="md:col-span-2">
              <label htmlFor="rollback-version" className="text-sm font-medium text-foreground/80">Версия для отката</label>
              <select id="rollback-version" className={inputClass} value={rollbackVersionId} onChange={(event) => setRollbackVersionId(event.target.value)} disabled={!targetId || rollbackVersions.length === 0}><option value="">— выберите проверенную версию —</option>{rollbackVersions.map((version) => <option key={version.id} value={version.id}>Версия {version.versionNo} · fact_checked · live подтверждён</option>)}</select>
              {targetId && rollbackVersions.length === 0 && <p className="mt-1 text-xs text-warning">Нет fact_checked-версий, ранее подтверждённых на выбранной цели.</p>}
            </div>
          )}
        </div>
        <button type="button" className={`${primaryClass} mt-3`} disabled={pending !== null || !targetId || (operation === "publish" ? !canPublish : !canRollback || !rollbackVersionId)} onClick={() => void release()}>{operation === "publish" ? "Запустить PR публикации" : "Запустить PR отката"}</button>
        {operation === "publish" && !canPublish && <p className="mt-2 text-xs text-muted-foreground">Нужна утверждённая текущая fact_checked-версия.</p>}
        {operation === "rollback" && !canRollback && <p className="mt-2 text-xs text-muted-foreground">Для отката нужна published-статья и версия, ранее подтверждённая на той же цели.</p>}
      </section>

      <section className={cardClass}>
        <h3 className="font-medium text-foreground">Цели публикации</h3>
        <div className="mt-3 space-y-2">
          {detail.targets.map((target) => (
            <div key={target.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border p-3">
              <div><p className="text-sm font-medium text-foreground/90">{target.name} {!target.enabled && <span className="text-xs text-muted-foreground">· отключена</span>}</p><p className="text-xs text-muted-foreground">{target.repository} · {target.baseBranch} · {target.contentPath}</p><a href={target.liveUrl} target="_blank" rel="noreferrer" className="text-xs text-success hover:underline">{target.liveUrl}</a></div>
              <div className="flex flex-wrap gap-2">
                <button type="button" className={secondaryClass} disabled={pending !== null} onClick={() => editTarget(target)}>Изменить</button>
                <button type="button" className={secondaryClass} disabled={pending !== null} onClick={() => void toggleTarget(target)}>{target.enabled ? "Отключить" : "Включить"}</button>
                <button type="button" className="rounded-md border border-danger/30 px-3 py-2 text-sm text-danger hover:bg-danger/10 disabled:opacity-50" disabled={pending !== null} onClick={() => void deleteTarget(target)}>Удалить</button>
              </div>
            </div>
          ))}
          {detail.targets.length === 0 && <Empty>Целей пока нет.</Empty>}
        </div>
        <form onSubmit={saveTarget} className="mt-4 grid gap-3 border-t border-border pt-4 md:grid-cols-2">
          <div className="md:col-span-2"><h3 className="text-sm font-medium text-foreground/80">{editingTargetId ? "Редактирование цели" : "Новая цель"}</h3></div>
          <div><label htmlFor="target-name" className="text-sm font-medium text-foreground/80">Название</label><input id="target-name" className={inputClass} required maxLength={200} value={targetForm.name} onChange={(event) => setTargetForm((value) => ({ ...value, name: event.target.value }))} /></div>
          <div><label htmlFor="target-credential" className="text-sm font-medium text-foreground/80">Учётная запись</label><select id="target-credential" className={inputClass} required value={targetForm.credentialId} onChange={(event) => setTargetForm((value) => ({ ...value, credentialId: event.target.value }))}><option value="">— выберите —</option>{!detail.credentials.some((credential) => credential.id === targetForm.credentialId) && targetForm.credentialId && <option value={targetForm.credentialId}>Текущая запись недоступна или невалидна</option>}{detail.credentials.map((credential) => <option key={credential.id} value={credential.id}>{credential.provider} · {credential.kind} · {credential.scope} · {credential.id.slice(0, 8)}</option>)}</select>{detail.credentials.length === 0 && <p className="mt-1 text-xs text-warning">Нет валидных GitHub static-учётных записей проекта или workspace.</p>}</div>
          <div><label htmlFor="target-repository" className="text-sm font-medium text-foreground/80">Репозиторий</label><input id="target-repository" className={inputClass} required pattern="[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+" placeholder="org/site" value={targetForm.repository} onChange={(event) => setTargetForm((value) => ({ ...value, repository: event.target.value }))} /></div>
          <div><label htmlFor="target-branch" className="text-sm font-medium text-foreground/80">Базовая ветка</label><input id="target-branch" className={inputClass} required maxLength={200} value={targetForm.baseBranch} onChange={(event) => setTargetForm((value) => ({ ...value, baseBranch: event.target.value }))} /></div>
          <div><label htmlFor="target-path" className="text-sm font-medium text-foreground/80">Каталог контента</label><input id="target-path" className={inputClass} required maxLength={500} placeholder="content/articles" value={targetForm.contentPath} onChange={(event) => setTargetForm((value) => ({ ...value, contentPath: event.target.value }))} /></div>
          <div><label htmlFor="target-live-url" className="text-sm font-medium text-foreground/80">Базовый URL сайта</label><input id="target-live-url" type="url" className={inputClass} required value={targetForm.liveUrl} onChange={(event) => setTargetForm((value) => ({ ...value, liveUrl: event.target.value }))} /></div>
          <div className="flex gap-2"><button type="submit" className={secondaryClass} disabled={pending !== null || !targetForm.credentialId}>{editingTargetId ? "Сохранить цель" : "Добавить цель"}</button>{editingTargetId && <button type="button" className={secondaryClass} disabled={pending !== null} onClick={resetTargetForm}>Отмена</button>}</div>
        </form>
      </section>

      <section className={cardClass}>
        <h3 className="font-medium text-foreground">История публикаций</h3>
        {detail.publications.length === 0 ? <div className="mt-3"><Empty>Публикаций и откатов пока не было.</Empty></div> : (
          <ul className="mt-3 divide-y divide-border">
            {detail.publications.map((publication) => (
              <li key={publication.id} className="py-2 text-sm">
                <span className="font-medium text-foreground/80">{publication.operation} · {PUBLICATION_STATUS_LABELS[publication.status] ?? publication.status}</span>
                <span className="ml-2 text-xs text-muted-foreground">{formatDate(publication.createdAt)}</span>
                {publication.prUrl && <a href={publication.prUrl} target="_blank" rel="noreferrer" className="ml-3 text-xs text-success hover:underline">Открыть PR</a>}
                <p className="mt-1 text-xs text-muted-foreground">Версия {publication.versionId.slice(0, 8)} · live проверка: {formatDate(publication.liveVerifiedAt)}{publication.error ? ` · ${publication.error}` : ""}</p>
                {publication.status === "pr_open" && <p className="mt-1 text-xs text-warning">PR открыт, но статья ещё не опубликована: нужен внешний merge/deploy.</p>}
                {publication.status === "verifying" && <p className="mt-1 text-xs text-info">Идёт проверка живой страницы; published пока не установлен.</p>}
                {publication.status === "published" && <p className="mt-1 text-xs text-success">Живая страница подтверждена {formatDate(publication.liveVerifiedAt)}.</p>}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
