import { notFound } from "next/navigation";
import Link from "next/link";
import type { Route } from "next";
import { NotFoundError, assertProjectAccess, getLatestRunManifestWithKey, getProjectDomain, listContentSchedules, listKeywordSets, listNeuroPromptSets, listNeuroPrompts, listPositionSnapshots, listProjectSnapshots, listScheduleHistory, listSemanticPlanningRows } from "@seo/db";
import { buildQuickWins, diffAuditSnapshots } from "@seo/core";
import MonitoringCharts from "@/components/monitoring-charts";
import MonitoringSchedules from "@/components/monitoring-schedules";
import NeuroPromptSets from "@/components/neuro-prompt-sets";
import { contentScheduleView } from "@/lib/content-dto";
import { scheduleHistoryView } from "@/lib/schedule-history";
import { loadMonitoringCharts } from "@/lib/monitoring-charts";
import { loadNeuroDashboard } from "@/lib/neuro-dashboard";
import NeuroDashboard from "@/components/neuro-dashboard";
import NeuroFilters from "@/components/neuro-filters";
import NeuroAnswers from "@/components/neuro-answers";
import GeoInsights, { type AiReferralSlice, type BrandPerceptionSlice } from "@/components/geo-insights";
import { clampPeriodDays, NEURO_PERIOD_OPTIONS } from "@/lib/neuro-dashboard";
import { engineLabel } from "@/lib/engine-labels";
import { NEURO_ENGINES } from "@seo/neuro";
import { parseAuditSnapshot } from "@/lib/audit-snapshot";
import { requireUser } from "@/lib/session";
import { getDb, withWorkspace } from "@/lib/db";
import { Card } from "@/components/ui/card";

export const dynamic = "force-dynamic";

export default async function ProjectMonitoringPage({ params, searchParams }: {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { projectId } = await params;
  const sp = await searchParams;
  const first = (value: string | string[] | undefined): string =>
    (Array.isArray(value) ? value[0] : value)?.trim() ?? "";
  const periodDays = clampPeriodDays(first(sp.period) || undefined);
  const engine = first(sp.engine);
  const setId = first(sp.set);
  const user = await requireUser();
  const actor = { userId: user.id, workspaceId: user.workspaceId, role: user.role };
  try {
    const { diff, snapshotCount, schedules, history, promptSets, sets, charts, keywordCount, region, device, projectDomain, quickWins, neuroDashboard, aiReferralRun, brandRun, keywordSets } = await withWorkspace(user.workspaceId, async () => {
      const db = getDb();
      const project = await assertProjectAccess(db, actor, projectId);
      const region = project.settings.region?.[0] ?? "213";
      const device = project.settings.deviceDefault ?? "desktop";
      const schedules = await listContentSchedules(db, actor, {
        projectId,
        includeDisabled: true,
        kinds: ["monitoring", "neuro_monitoring", "digest_weekly"],
        limit: 100,
      });
      const promptSetRows = await listNeuroPromptSets(db, projectId);
      const sets = [] as Array<{
        id: string;
        name: string;
        brand: string;
        domain: string;
        competitors: string[];
        region: string | null;
        language: string;
        prompts: Awaited<ReturnType<typeof listNeuroPrompts>>;
      }>;
      for (const set of promptSetRows) {
        const prompts = await listNeuroPrompts(db, set.id, 1000);
        sets.push({ ...set, prompts });
      }
      const promptSets = sets.map((set) => ({ id: set.id, name: set.name, promptCount: set.prompts.length }));
      const keywordSetRows = await listKeywordSets(db, projectId);
      const semantics = await listSemanticPlanningRows(db, { projectId, region });
      const snapshots = (await listProjectSnapshots(db, actor, projectId, { limit: 50 }))
        .filter((entry) => entry.label === "Audit snapshot");
      const current = snapshots[0] ? parseAuditSnapshot(snapshots[0].data) : null;
      const previous = snapshots[1] ? parseAuditSnapshot(snapshots[1].data) : null;
      const filters = {
        periodDays,
        ...(engine ? { engine } : {}),
        ...(setId ? { setId } : {}),
      };
      const [charts, projectDomain, positionRows, neuroDashboard, aiReferralRun, brandRun] = await Promise.all([
        loadMonitoringCharts(db, projectId, filters),
        getProjectDomain(db, projectId),
        listPositionSnapshots(db, { projectId, windowDays: 56 }),
        loadNeuroDashboard(db, {
          projectId,
          projectRegion: project.settings.region?.[0] ?? null,
          ...filters,
        }),
        getLatestRunManifestWithKey(db, projectId, "aiReferrals"),
        getLatestRunManifestWithKey(db, projectId, "brandPerception"),
      ]);
      const quickWins = buildQuickWins(positionRows, { windowDays: 56 }).wins.slice(0, 15);
      return {
        snapshotCount: snapshots.length,
        diff: current ? diffAuditSnapshots(previous, current) : null,
        schedules: schedules.map(contentScheduleView),
        history: schedules.length ? await listScheduleHistory(db, actor, projectId, schedules.map((row) => row.id)) : [],
        promptSets,
        sets,
        charts,
        keywordCount: semantics.length,
        region,
        device,
        projectDomain: projectDomain ?? "",
        quickWins,
        neuroDashboard,
        aiReferralRun,
        brandRun,
        keywordSets: keywordSetRows.map((set) => ({ id: set.id, name: set.name })),
      };
    });
    return (
      <>
        <h2 className="text-lg font-semibold text-foreground">Инкрементальный мониторинг</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Снимков аудита: {snapshotCount}. Сравниваются два последних обхода; первый снимок становится baseline, а не выдуманным улучшением.
        </p>
        {!diff ? (
          <div className="mt-5 rounded-lg border border-border bg-card p-4 text-sm text-muted-foreground">
            <p>Снимков аудита пока нет — мониторинг сравнивает два последних обхода.</p>
            <Link
              href={`/scenarios/quick_audit?project=${projectId}` as Route}
              className="mt-3 inline-block rounded-md bg-success px-3 py-1.5 text-sm font-medium text-white hover:opacity-90"
            >
              Запустить «Быстрый аудит» →
            </Link>
          </div>
        ) : diff.kind === "baseline" ? (
          <div className="mt-5 rounded-md border border-success/30 bg-success/10 p-4 text-sm text-success">
            Baseline создан: {diff.snapshot.pages.length} страниц, {diff.snapshot.findings.length} находок. Следующий аудит покажет изменения.
          </div>
        ) : (
          <div className="mt-5 space-y-4">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {[
                ["Новые", diff.findings.new.length],
                ["Исчезли", diff.findings.resolved.length],
                ["Ухудшились", diff.findings.worsened.length],
                ["Улучшились", diff.findings.improved.length],
              ].map(([label, value]) => (
                <Card key={String(label)} className="rounded-xl border border-border bg-card p-4">
                  <div className="text-xs text-muted-foreground">{label}</div>
                  <div className="mt-1.5 text-2xl font-semibold tracking-tight text-foreground tabular-nums">{value}</div>
                </Card>
              ))}
            </div>
            <section className="rounded-xl border border-border bg-card p-5">
              <h2 className="font-semibold text-foreground">Алерты по корневой причине</h2>
              {diff.rootCauseAlerts.length === 0 ? (
                <p className="mt-2 text-sm text-muted-foreground">Новых или ухудшившихся групп нет.</p>
              ) : (
                <ul className="mt-2 divide-y divide-border">
                  {diff.rootCauseAlerts.map((alert) => (
                    <li key={alert.rootCause} className="py-2 text-sm">
                      <span className="font-medium text-foreground">{alert.rootCause}</span>
                      <span className="ml-2 text-xs text-muted-foreground">{alert.severity} · URL: {alert.urls.length} · новых: {alert.newFindingKeys.length} · ухудшилось: {alert.worsenedFindingKeys.length}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
            <section className="rounded-xl border border-border bg-card p-5">
              <h2 className="font-semibold text-foreground">Изменения страниц</h2>
              {diff.changedPages.length === 0 ? (
                <p className="mt-2 text-sm text-muted-foreground">Status/title/canonical/noindex не изменились.</p>
              ) : (
                <ul className="mt-2 divide-y divide-border">
                  {diff.changedPages.slice(0, 100).map((page) => (
                    <li key={page.url} className="py-2 text-sm">
                      <div className="break-all text-foreground/90">{page.url}</div>
                      <div className="mt-1 text-xs text-muted-foreground">{page.changes.map((change) => `${change.field}: ${String(change.from)} → ${String(change.to)}`).join(" · ")}</div>
                    </li>
                  ))}
                </ul>
              )}
            </section>
            {diff.sitemap && (
              <section className="rounded-lg border border-border bg-card p-4">
                <h2 className="font-medium text-foreground">Sitemap: +{diff.sitemap.added.length} / −{diff.sitemap.removed.length}</h2>
                <p className="mt-2 text-sm text-muted-foreground">Добавлено: {diff.sitemap.added.slice(0, 10).join(", ") || "—"}. Удалено: {diff.sitemap.removed.slice(0, 10).join(", ") || "—"}.</p>
              </section>
            )}
          </div>
        )}
        {quickWins.length > 0 && (
          <section className="mt-6 rounded-xl border border-border bg-card p-5">
            <h2 className="font-semibold text-foreground">Быстрые победы</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Ключи на позициях 11–30: дотянуть до ТОП-10 дешевле, чем выводить новые. Обновите title/description и докройте раздел на целевой странице.
            </p>
            <ul className="mt-3 divide-y divide-success/20">
              {quickWins.map((win) => (
                <li key={`${win.keywordId}|${win.engine}|${win.region}|${win.device}`} className="flex flex-wrap items-baseline gap-x-3 py-2 text-sm">
                  <span className="font-medium text-foreground">{win.phrase}</span>
                  <span className="text-xs text-muted-foreground">
                    #{win.position}
                    {win.previousPosition !== null && win.previousPosition !== win.position
                      ? ` (было #${win.previousPosition})`
                      : ""}
                    {" · "}{win.engine}
                  </span>
                  <span className="break-all text-xs text-muted-foreground">{win.url}</span>
                </li>
              ))}
            </ul>
          </section>
        )}

        <NeuroFilters
          projectId={projectId}
          periods={NEURO_PERIOD_OPTIONS.map((days) => ({ value: String(days), label: `${days} дней` }))}
          engines={NEURO_ENGINES.map((value) => ({ value, label: engineLabel(value) }))}
          sets={promptSets.map((set) => ({ value: set.id, label: set.name }))}
          period={String(periodDays)}
          engine={engine}
          setId={setId}
        />

        <NeuroDashboard model={neuroDashboard} />

        <NeuroAnswers
          projectId={projectId}
          sets={sets.map((set) => ({
            id: set.id,
            name: set.name,
            brand: set.brand,
            domain: set.domain,
            competitors: set.competitors,
            prompts: set.prompts.map((prompt) => ({ id: prompt.id, text: prompt.text })),
          }))}
        />

        <GeoInsights
          projectId={projectId}
          aiReferrals={aiReferralRun
            ? {
                ...(aiReferralRun.manifest.aiReferrals as AiReferralSlice),
                runId: aiReferralRun.runId,
                createdAt: aiReferralRun.createdAt.toISOString(),
              }
            : null}
          brandPerception={brandRun
            ? {
                ...(brandRun.manifest.brandPerception as BrandPerceptionSlice),
                runId: brandRun.runId,
                createdAt: brandRun.createdAt.toISOString(),
              }
            : null}
        />

        <div className="mt-6">
          <h2 className="text-lg font-semibold text-foreground">Динамика</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Графики по собранным данным: нейро-видимость, трафик, позиции и оценки.
          </p>
          <div className="mt-3">
            <MonitoringCharts panels={charts} />
          </div>
        </div>

        <div className="mt-8">
          <NeuroPromptSets
            projectId={projectId}
            initialSets={sets}
            projectDomain={projectDomain}
            keywordSets={keywordSets}
          />
        </div>

        <div className="mt-8">
          <MonitoringSchedules
            projectId={projectId}
            initialSchedules={schedules}
            history={await scheduleHistoryView(history)}
            promptSets={promptSets}
            defaultRegion={region}
            defaultDevice={device}
            keywordCount={keywordCount}
          />
        </div>
      </>
    );
  } catch (error) {
    if (error instanceof NotFoundError) notFound();
    throw error;
  }
}
