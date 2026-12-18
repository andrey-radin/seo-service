import { listProjectReports, listProjectRuns } from "@seo/db";
import { getPipelineDescriptor, getTool } from "@seo/tools";
import { requireUser } from "@/lib/session";
import { getDb, withWorkspace } from "@/lib/db";
import ProjectResults from "@/components/project-results";
import ProjectReportActions from "@/components/project-report-actions";

export const dynamic = "force-dynamic";

const REPORT_LABELS: Record<string, string> = {
  quick_audit: "Быстрый аудит",
  quick_audit_pages: "Быстрый аудит · страницы",
  quick_audit_findings: "Быстрый аудит · находки",
  full_diagnostics: "Полная диагностика",
  full_diagnostics_pages: "Полная диагностика · страницы",
  full_diagnostics_findings: "Полная диагностика · находки",
  full_diagnostics_workbook: "Полная диагностика · книга",
  seo_tags: "SEO-теги",
  seo_tags_csv: "SEO-теги · таблица",
  monitoring: "Мониторинг",
  monitoring_positions: "Мониторинг · позиции",
  neuro_monitoring_metrics: "Нейро-мониторинг · метрики",
  subdomains: "Поддомены",
  mirrors: "Зеркала",
  meta_tags: "Метатеги",
  copywriting_brief: "ТЗ на копирайтинг",
  seo_article: "SEO-статья",
  geo_materials: "GEO-материалы",
  topics: "Темы для статей",
  project_export: "Экспорт проекта",
  project_summary: "Отчёт проекта",
  weekly_digest: "Еженедельный дайджест",
  webmaster_queries: "Запросы Вебмастер",
};

function runTitle(toolId: string | null): string {
  if (!toolId) return "Запуск";
  if (toolId.startsWith("pipeline:")) {
    try {
      return getPipelineDescriptor(toolId.slice("pipeline:".length)).titleRu;
    } catch {
      return toolId;
    }
  }
  try {
    return getTool(toolId).titleRu;
  } catch {
    return toolId;
  }
}

export default async function ProjectResultsPage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;
  const user = await requireUser();
  const { runs, reports } = await withWorkspace(user.workspaceId, async () => {
    const db = getDb();
    const runRows = await listProjectRuns(db, projectId, 100);
    const reportRows = await listProjectReports(db, projectId, 100);
    return { runs: runRows, reports: reportRows };
  });

  return (
    <>
      <h2 className="text-lg font-semibold text-foreground">Результаты проекта</h2>
      <p className="mt-1 text-sm text-muted-foreground">Запуски и готовые файлы в одном месте: поиск, тип и статус.</p>
      <ProjectReportActions projectId={projectId} />
      <div className="mt-5">
        <ProjectResults
          runs={runs.map((run) => ({
            id: run.id,
            title: runTitle(run.toolId),
            kind: run.kind,
            status: run.status,
            createdAt: run.createdAt.toISOString(),
            creditsUsed: run.creditsUsed,
            degradations: run.degradations,
          }))}
          reports={reports.map((report) => ({
            id: report.id,
            title: REPORT_LABELS[report.template] ?? report.template,
            format: report.format,
            createdAt: report.createdAt.toISOString(),
            path: report.path,
            evidenceComplete: report.evidenceComplete,
          }))}
        />
      </div>
    </>
  );
}
