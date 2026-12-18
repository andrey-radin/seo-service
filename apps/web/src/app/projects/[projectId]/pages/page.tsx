import type { Route } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getProjectPageAudit, NotFoundError } from "@seo/db";
import { Badge } from "@/components/ui/badge";
import { ACTION_STATUS_LABELS, RULE_LABELS } from "@/lib/audit-labels";
import { formatMskDateTime } from "@/lib/datetime";
import { getDb, withWorkspace } from "@/lib/db";
import { comparePageFindings, isPageUrl } from "@/lib/page-audit";
import { requireUser } from "@/lib/session";

const STATES = {
  found: { label: "Обнаружено", tone: "warning" },
  repeated: { label: "Проблема сохраняется", tone: "warning" },
  fixed: { label: "Исправлено", tone: "success" },
  unconfirmed: { label: "Исправление не подтверждено", tone: "neutral" },
} as const;

const SEVERITY: Record<string, string> = {
  critical: "Критичная", warning: "Предупреждение", info: "Информация",
};

function fact(value: unknown) {
  if (value === null || value === "") return "Отсутствует";
  return typeof value === "string" || typeof value === "number" ? value : "Нет данных";
}

export default async function PageCard({ params, searchParams }: {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<{ url?: string | string[] }>;
}) {
  const user = await requireUser();
  const { projectId } = await params;
  const { url } = await searchParams;
  if (!isPageUrl(url)) notFound();
  const actor = { userId: user.id, workspaceId: user.workspaceId, role: user.role };
  const data = await withWorkspace(user.workspaceId, () => getProjectPageAudit(getDb(), actor, projectId, url))
    .catch((error: unknown) => {
      if (error instanceof NotFoundError) notFound();
      throw error;
    });
  if (!data) notFound();

  const { audits, tasks } = data;
  const [current, previous] = audits;
  const page = current?.page;
  const rules = comparePageFindings(current, previous);
  return (
    <article className="mt-6 space-y-6 text-sm wrap-anywhere">
      <div>
        <h2 className="text-lg font-semibold">Карточка страницы</h2>
        <a href={url} target="_blank" rel="noreferrer" className="inline-block max-w-full py-2">
          <span className="text-success underline underline-offset-4">{url} ↗</span>
        </a>
      </div>

      <section aria-label="Проверки страницы" className="rounded-lg border border-border bg-card">
        {current ? (
          <div className="grid gap-4 p-4 sm:grid-cols-2">
            {audits.map((audit, index) => (
              <div key={audit.id}>
                <h3 className="text-xs text-muted-foreground">{index === 0 ? "Последний аудит" : "Предыдущий аудит"}</h3>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <Link href={`/runs/${audit.id}` as Route} className="py-1">
                    <time className="font-medium tabular-nums underline underline-offset-4" dateTime={audit.finishedAt.toISOString()}>
                      {formatMskDateTime(audit.finishedAt)} МСК
                    </time>
                  </Link>
                  {audit.page?.status != null
                    ? <Badge tone={audit.page.status >= 400 ? "danger" : "neutral"}>HTTP {audit.page.status}</Badge>
                    : <span className="text-muted-foreground">Нет данных об ответе</span>}
                </div>
              </div>
            ))}
            {!previous && <p className="self-center text-muted-foreground">Нет предыдущего аудита для сравнения.</p>}
          </div>
        ) : <p className="p-4 text-muted-foreground">Завершённых аудитов пока нет.</p>}
        {page ? (
          <dl className="grid gap-x-4 gap-y-1 border-t border-border p-4 sm:grid-cols-[9rem_1fr] sm:gap-y-3 [&_dt]:text-muted-foreground">
            {page.finalUrl && page.finalUrl !== url && <><dt>Конечный URL</dt><dd>{page.finalUrl}</dd></>}
            <dt>Title</dt><dd>{fact(page.meta.title)}</dd>
            <dt>Description</dt><dd>{fact(page.meta.description)}</dd>
            <dt>Canonical</dt><dd>{fact(page.meta.canonical)}</dd>
            <dt>Заголовков H1</dt><dd>{fact(page.meta.h1Count)}</dd>
            <dt>Слов на странице</dt><dd>{fact(page.meta.wordCount)}</dd>
          </dl>
        ) : current && <p className="border-t border-border p-4 text-muted-foreground">В последнем обходе нет данных страницы.</p>}
      </section>

      <section aria-labelledby="page-findings">
        <h3 id="page-findings" className="text-base font-semibold">Контроль исправлений</h3>
        {rules.length ? (
          <ul className="mt-2 divide-y divide-border border-y border-border">
            {rules.map(({ ruleId, state, severity }) => (
              <li key={ruleId} className="flex flex-wrap items-center justify-between gap-2 py-3">
                <div>
                  <p className="font-medium">{RULE_LABELS[ruleId] ?? ruleId}</p>
                  <p className="text-xs text-muted-foreground">{SEVERITY[severity] ?? severity}</p>
                </div>
                <Badge tone={STATES[state].tone}>{STATES[state].label}</Badge>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-2 text-muted-foreground">
            {page ? "Для этого URL нет сохранённых находок." : "Нет данных для проверки исправлений."}
          </p>
        )}
        {rules.some((row) => row.state === "unconfirmed") && (
          <p className="mt-2 text-muted-foreground">Для подтверждения нужен успешный повторный обход страницы с проверкой того же правила.</p>
        )}
      </section>

      <section aria-labelledby="page-tasks">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 id="page-tasks" className="text-base font-semibold">Связанные задачи</h3>
          <Link href={`/projects/${projectId}/actions` as Route} className="py-2 hover:underline">План работ →</Link>
        </div>
        {tasks.length ? (
          <ul className="divide-y divide-border border-y border-border">
            {tasks.map((task) => (
              <li key={task.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                <span>{task.title}</span>
                <Badge>{ACTION_STATUS_LABELS[task.status] ?? task.status}</Badge>
              </li>
            ))}
          </ul>
        ) : <p className="mt-2 text-muted-foreground">Для этой страницы задач нет.</p>}
      </section>
    </article>
  );
}
