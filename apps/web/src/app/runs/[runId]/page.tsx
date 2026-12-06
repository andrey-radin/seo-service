import Link from "next/link";
import { notFound } from "next/navigation";
import type { Route } from "next";
import { uuidSchema } from "@seo/shared";
import { NotFoundError, assertProjectAccess, runs } from "@seo/db";
import { eq } from "drizzle-orm";
import { requireUser } from "@/lib/session";
import { getDb, withWorkspace } from "@/lib/db";
import AppShell from "@/components/app-shell";
import EmptyState from "@/components/empty-state";

export const dynamic = "force-dynamic";

/**
 * Детали запуска (§7): статус, кредиты и человекочитаемая сводка манифеста.
 * Патч v3.8.1 §6: для SERP считается «экономия кредитов» по cacheSource
 * (project/internal_cache — результат не ходил в провайдер); §4 — drifted
 * парсеры; §2 — качество цитирования; §3 — cold-start notes из агрегата.
 */

const STATUS_STYLES: Record<string, string> = {
  completed: "bg-emerald-100 text-emerald-700",
  ok: "bg-emerald-100 text-emerald-700",
  success: "bg-emerald-100 text-emerald-700",
  running: "bg-blue-100 text-blue-700",
  queued: "bg-zinc-100 text-zinc-600",
  pending: "bg-zinc-100 text-zinc-600",
  failed: "bg-red-100 text-red-700",
  error: "bg-red-100 text-red-700",
  cancelled: "bg-zinc-100 text-zinc-500",
};

const STATUS_LABELS: Record<string, string> = {
  completed: "завершён",
  ok: "завершён",
  success: "завершён",
  running: "выполняется",
  queued: "в очереди",
  pending: "ожидает",
  failed: "ошибка",
  error: "ошибка",
  cancelled: "отменён",
};

const CACHE_SOURCE_LABELS: Record<string, string> = {
  fresh: "свежий сбор",
  project: "кэш проекта",
  internal_cache: "кэш workspace (другой проект)",
};

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return isObject(value) ? value : null;
}

function stringList(value: unknown): string[] {
  return asArray(value).filter((item): item is string => typeof item === "string");
}

function Section({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="mt-6 rounded-lg border border-zinc-200 bg-white p-4">
      <h2 className="text-base font-medium text-zinc-500">{title}</h2>
      {subtitle && <p className="mt-1 text-xs text-zinc-400">{subtitle}</p>}
      <div className="mt-3">{children}</div>
    </section>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return <EmptyState>{children}</EmptyState>;
}

function Notes({ items }: { items: string[] }) {
  if (items.length === 0) return null;
  return (
    <ul className="list-disc space-y-1 pl-5 text-sm text-zinc-600">
      {items.map((note, index) => (
        <li key={index}>{note}</li>
      ))}
    </ul>
  );
}

export default async function RunDetailPage({ params }: { params: Promise<{ runId: string }> }) {
  const user = await requireUser();
  const { runId } = await params;
  if (!uuidSchema.safeParse(runId).success) notFound();

  const actor = { userId: user.id, workspaceId: user.workspaceId, role: user.role };
  const run = await withWorkspace(user.workspaceId, async () => {
    const db = getDb();
    const runRows = await db.select().from(runs).where(eq(runs.id, runId)).limit(1);
    const run = runRows[0];
    if (!run) return null;
    try {
      if (run.projectId !== null) {
        await assertProjectAccess(db, actor, run.projectId);
      } else if (run.initiatedBy !== user.id) {
        return null;
      }
    } catch (error) {
      if (error instanceof NotFoundError) return null;
      throw error;
    }
    return run;
  });
  if (!run) notFound();

  const manifest = isObject(run.manifest) ? run.manifest : {};

  const serpItems = asArray(manifest.serp)
    .map((item) => asRecord(item))
    .filter((item): item is Record<string, unknown> => item !== null)
    .map((item) => ({
      query: typeof item.query === "string" ? item.query : "?",
      engine: typeof item.engine === "string" ? item.engine : "?",
      status: typeof item.status === "string" ? item.status : "?",
      organicPosition: typeof item.organicPosition === "number" ? item.organicPosition : null,
      cached: item.cached === true,
      cacheSource: typeof item.cacheSource === "string" ? item.cacheSource : "fresh",
    }));
  const serpBySource = new Map<string, number>();
  for (const item of serpItems) {
    serpBySource.set(item.cacheSource, (serpBySource.get(item.cacheSource) ?? 0) + 1);
  }
  const fromCache = (serpBySource.get("project") ?? 0) + (serpBySource.get("internal_cache") ?? 0);

  // Один run = unit-джоба на движок: отчёты копятся в manifest.neuroChecks[]
  // (атомарный append); neuroCheck — legacy-ключ одиночных прогонов.
  const neuroChecks = [
    ...asArray(manifest.neuroChecks),
    ...(manifest.neuroCheck !== undefined ? [manifest.neuroCheck] : []),
  ]
    .map((item) => asRecord(item))
    .filter((item): item is Record<string, unknown> => item !== null);
  const neuroMetrics = asRecord(manifest.neuroMetrics);
  const parserCanary = asRecord(manifest.parserCanary);
  const aiBotLogs = asRecord(manifest.aiBotLogs);
  const sessionHealth = asRecord(manifest.neuroSessionHealth);
  const cannibalization = asRecord(manifest.cannibalization);
  const pageDrift = asRecord(manifest.pageDrift);
  const degradations = stringList(run.degradations);

  const duration =
    run.finishedAt && run.createdAt
      ? Math.round((run.finishedAt.getTime() - run.createdAt.getTime()) / 1000)
      : null;

  return (
    <AppShell>
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-zinc-900">
            {run.toolId ?? run.kind} · запуск
          </h1>
          <p className="mt-1 text-sm text-zinc-500">
            {run.createdAt.toISOString().slice(0, 16).replace("T", " ")}
            {duration !== null && duration >= 0 ? ` · ${duration}с` : ""} · кредиты{" "}
            {run.creditsUsed}/{run.creditsReserved}
            {run.projectId !== null && (
              <>
                {" · "}
                <Link
                  href={`/projects/${run.projectId}` as Route}
                  className="text-emerald-700 hover:underline"
                >
                  проект
                </Link>
              </>
            )}
          </p>
        </div>
        <span
          className={`rounded px-2 py-0.5 text-xs ${
            STATUS_STYLES[run.status] ?? "bg-zinc-100 text-zinc-600"
          }`}
        >
          {STATUS_LABELS[run.status] ?? run.status}
        </span>
      </div>

      {degradations.length > 0 && (
        <p className="mt-3 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
          Деградации: {degradations.join(", ")}
        </p>
      )}

      <Section
        title="SERP: источники результатов"
        subtitle="Патч v3.8.1 §6: internal_cache — результат собран другим проектом workspace, повторного сбора не было."
      >
        {serpItems.length === 0 ? (
          <Empty>Позиции не собирались (или инструмент другой).</Empty>
        ) : (
          <div>
            <p className="text-sm text-zinc-700">
              Запросов: {serpItems.length}
              {fromCache > 0 && (
                <span className="ml-2 rounded bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-700">
                  экономия кредитов: {fromCache} из кэша
                </span>
              )}
            </p>
            <ul className="mt-2 space-y-1 text-xs text-zinc-500">
              {[...serpBySource.entries()].map(([source, count]) => (
                <li key={source}>
                  {CACHE_SOURCE_LABELS[source] ?? source}: {count}
                </li>
              ))}
            </ul>
            <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[560px] text-left text-sm">
              <thead>
                <tr className="border-b border-zinc-200 text-xs uppercase text-zinc-500">
                  <th className="py-2 pr-4">Запрос</th>
                  <th className="py-2 pr-4">Движок</th>
                  <th className="py-2 pr-4">Позиция</th>
                  <th className="py-2">Источник</th>
                </tr>
              </thead>
              <tbody>
                {serpItems.slice(0, 50).map((item, index) => (
                  <tr key={index} className="border-b border-zinc-100">
                    <td className="py-1.5 pr-4 text-zinc-800">{item.query}</td>
                    <td className="py-1.5 pr-4 text-zinc-600">{item.engine}</td>
                    <td className="py-1.5 pr-4 text-zinc-600">
                      {item.status === "ok" ? (item.organicPosition ?? "—") : item.status}
                    </td>
                    <td className="py-1.5 text-xs">
                      <span
                        className={`rounded px-1.5 py-0.5 ${
                          item.cacheSource === "internal_cache"
                            ? "bg-emerald-100 text-emerald-700"
                            : item.cacheSource === "project"
                              ? "bg-blue-100 text-blue-700"
                              : "bg-zinc-100 text-zinc-600"
                        }`}
                      >
                        {CACHE_SOURCE_LABELS[item.cacheSource] ?? item.cacheSource}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          </div>
        )}
      </Section>

      {neuroChecks.length > 0 && (
        <Section
          title="Нейро-проверки"
          subtitle="Патч v3.8.1 §2: citation_quality — эвристика + LLM-уровень по квоте. Серия повторов — доля попаданий + интервал Уилсона."
        >
          {neuroChecks.map((report, index) => (
            <div key={index} className={index > 0 ? "mt-4 border-t border-zinc-100 pt-3" : ""}>
              {asArray(report.engines).length > 0 && (
                <p className="mb-1 text-xs text-zinc-500">
                  Движки: {asArray(report.engines).join(", ")}
                  {typeof report.repeats === "number" && report.repeats > 1
                    ? ` · повторов на промпт: ${report.repeats}`
                    : ""}
                </p>
              )}
              <Notes items={stringList(report.notes)} />
            </div>
          ))}
        </Section>
      )}

      {neuroMetrics !== null && (
        <Section
          title="Нейро-агрегат"
          subtitle="Патч v3.8.1 §3: при checks < 12 агрегат честно помечает холодный старт."
        >
          <Notes items={stringList(neuroMetrics.notes)} />
        </Section>
      )}

      {parserCanary !== null && (
        <Section
          title="Canary парсеров"
          subtitle="Патч v3.8.1 §4: отклонение структуры ответа > 20% ставит парсер на паузу."
        >
          {asArray(parserCanary.drifted).length > 0 ? (
            <p className="text-sm text-red-700">
              Дрейф парсеров: {asArray(parserCanary.drifted).join(", ")} — новые проверки на
              паузе до обновления селекторов.
            </p>
          ) : (
            <p className="text-sm text-emerald-700">Отклонений не найдено: парсеры в порядке.</p>
          )}
          <div className="mt-2">
            <Notes items={stringList(parserCanary.notes)} />
          </div>
        </Section>
      )}

      {sessionHealth !== null && (
        <Section title="Health-check сессий" subtitle="§13.2: живость сессий движков.">
          <p className="text-sm text-zinc-700">
            Проверено: {typeof sessionHealth.checked === "number" ? sessionHealth.checked : "?"} ·
            OK: {typeof sessionHealth.ok === "number" ? sessionHealth.ok : "?"}
          </p>
          <div className="mt-2">
            <Notes items={stringList(sessionHealth.notes)} />
          </div>
        </Section>
      )}

      {aiBotLogs !== null && (
        <Section
          title="AI-боты в логах"
          subtitle="Патч v3.8.1 §5: сканирование access-лога, 0 кредитов."
        >
          <p className="text-sm text-zinc-700">
            Строк: {typeof aiBotLogs.totalLines === "number" ? aiBotLogs.totalLines : "?"} ·
            совпало: {typeof aiBotLogs.matchedLines === "number" ? aiBotLogs.matchedLines : "?"}
          </p>
          {Array.isArray(aiBotLogs.byBot) && aiBotLogs.byBot.length > 0 ? (
            <ul className="mt-2 space-y-1 text-sm text-zinc-600">
              {asArray(aiBotLogs.byBot)
                .map((row) => asRecord(row))
                .filter((row): row is Record<string, unknown> => row !== null)
                .slice(0, 10)
                .map((row, index) => (
                  <li key={index}>
                    {typeof row.bot === "string" ? row.bot : "?"}:{" "}
                    {typeof row.hits === "number" ? row.hits : "?"} (
                    {typeof row.uniqueIps === "number" ? row.uniqueIps : "?"} IP)
                  </li>
                ))}
            </ul>
          ) : null}
          <div className="mt-2">
            <Notes items={stringList(aiBotLogs.notes)} />
          </div>
        </Section>
      )}

      {cannibalization !== null && (
        <Section
          title="Каннибализация и keymap"
          subtitle="Конфликты URL по запросам + реестр «страница ↔ ключи» из позиций и target-назначений."
        >
          <p className="text-sm text-zinc-700">
            Фраз в окне: {typeof cannibalization.keywordsScanned === "number" ? cannibalization.keywordsScanned : "?"} ·
            с конфликтами: {typeof cannibalization.keywordsWithConflicts === "number" ? cannibalization.keywordsWithConflicts : "?"} ·
            задач в TO DO: {isObject(cannibalization.todo) && typeof cannibalization.todo.persisted === "number" ? cannibalization.todo.persisted : "?"}
          </p>
          {asArray(cannibalization.conflicts).length > 0 && (
            <ul className="mt-2 space-y-1 text-sm text-zinc-600">
              {asArray(cannibalization.conflicts)
                .map((item) => asRecord(item))
                .filter((item): item is Record<string, unknown> => item !== null)
                .slice(0, 20)
                .map((conflict, index) => (
                  <li key={index}>
                    <span className="font-medium text-zinc-800">
                      {typeof conflict.phrase === "string" && conflict.phrase !== ""
                        ? `«${conflict.phrase}»`
                        : "?"}
                    </span>{" "}
                    <span className="text-xs text-zinc-500">
                      {conflict.kind === "multi_url"
                        ? "несколько URL в ТОП"
                        : conflict.kind === "ranking_switch"
                          ? "смена лидера"
                          : conflict.kind === "multi_target"
                            ? "конфликт target"
                            : String(conflict.kind ?? "")}
                    </span>
                    {typeof conflict.detail === "string" && conflict.detail !== "" && (
                      <span className="text-zinc-500"> — {conflict.detail}</span>
                    )}
                  </li>
                ))}
            </ul>
          )}
          {isObject(cannibalization.keymap) && asArray(cannibalization.keymap.entries).length > 0 && (
            <div className="mt-4">
              <p className="text-xs font-medium uppercase text-zinc-500">
                Keymap: страниц {typeof cannibalization.keymap.pagesMapped === "number" ? cannibalization.keymap.pagesMapped : "?"} ·
                ключей {typeof cannibalization.keymap.keywordsMapped === "number" ? cannibalization.keymap.keywordsMapped : "?"}
              </p>
              <div className="mt-2 overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-zinc-200 text-xs uppercase text-zinc-500">
                    <th className="py-2 pr-4">Страница</th>
                    <th className="py-2">Ключи</th>
                  </tr>
                </thead>
                <tbody>
                  {asArray(cannibalization.keymap.entries)
                    .map((item) => asRecord(item))
                    .filter((item): item is Record<string, unknown> => item !== null)
                    .slice(0, 50)
                    .map((entry, index) => (
                      <tr key={index} className="border-b border-zinc-100 align-top">
                        <td className="max-w-[280px] truncate py-1.5 pr-4 text-zinc-800" title={typeof entry.url === "string" ? entry.url : ""}>
                          {typeof entry.url === "string" ? entry.url : "?"}
                        </td>
                        <td className="py-1.5 text-xs text-zinc-600">
                          {asArray(entry.keywords)
                            .map((keyword) => asRecord(keyword))
                            .filter((keyword): keyword is Record<string, unknown> => keyword !== null)
                            .map((keyword) => {
                              const phrase = typeof keyword.phrase === "string" ? keyword.phrase : "?";
                              const position = typeof keyword.position === "number" ? keyword.position : null;
                              const marks = [
                                keyword.inSerpTop === true ? "SERP" : null,
                                keyword.isPrimaryTarget === true ? "primary" : keyword.isTarget === true ? "target" : null,
                              ].filter(Boolean).join("+");
                              return `${phrase}${position !== null ? ` (#${position})` : ""}${marks ? ` [${marks}]` : ""}`;
                            })
                            .join("; ")}
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
              </div>
            </div>
          )}
          <div className="mt-2">
            <Notes items={stringList(cannibalization.notes)} />
          </div>
        </Section>
      )}

      {pageDrift !== null && (
        <Section
          title="Дрифт страниц"
          subtitle="Сравнение живых страниц с baseline-снимком публикации: title, canonical, H1, объём, noindex."
        >
          <p className="text-sm text-zinc-700">
            Проверено: {typeof pageDrift.checked === "number" ? pageDrift.checked : "?"} ·
            без baseline: {typeof pageDrift.skipped === "number" ? pageDrift.skipped : "?"} ·
            с изменениями: {typeof pageDrift.drifted === "number" ? pageDrift.drifted : "?"}
          </p>
          {asArray(pageDrift.pages)
            .map((item) => asRecord(item))
            .filter((item): item is Record<string, unknown> => item !== null)
            .filter((page) => asArray(page.changes).length > 0 || typeof page.error === "string")
            .slice(0, 30)
            .map((page, index) => (
              <div key={index} className="mt-3 border-t border-zinc-100 pt-2 text-sm">
                <p className="font-medium text-zinc-800">
                  {typeof page.slug === "string" && page.slug !== "" ? page.slug : typeof page.url === "string" ? page.url : "?"}
                </p>
                {typeof page.error === "string" && page.error !== "" && (
                  <p className="text-xs text-amber-700">{page.error}</p>
                )}
                <ul className="mt-1 space-y-0.5 text-xs text-zinc-600">
                  {asArray(page.changes)
                    .map((item) => asRecord(item))
                    .filter((item): item is Record<string, unknown> => item !== null)
                    .map((change, changeIndex) => (
                      <li key={changeIndex}>
                        {typeof change.field === "string" ? change.field : "?"}:{" "}
                        <span className="text-zinc-500">{String(change.was ?? "").slice(0, 80)}</span>
                        {" → "}
                        <span className="text-zinc-800">{String(change.now ?? "").slice(0, 80)}</span>
                      </li>
                    ))}
                </ul>
              </div>
            ))}
        </Section>
      )}
    </AppShell>
  );
}
