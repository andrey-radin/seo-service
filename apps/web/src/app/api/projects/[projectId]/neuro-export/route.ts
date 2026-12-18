import { assertProjectAccess, NotFoundError } from "@seo/db";
import { getDb, withWorkspace } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import {
  buildNeuroExportCsv,
  clampPeriodDays,
  loadNeuroDashboard,
} from "@/lib/neuro-dashboard";
import { withUiApiError } from "@/lib/api-error";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ projectId: string }> };

/**
 * CSV-экспорт GEO-дашборда с теми же фильтрами, что и страница
 * (`period`, `engine`, `set`): движки и промпты с честными «н/д».
 */
async function GETImpl(request: Request, { params }: Context) {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "unauthorized" }, { status: 401 });
  const { projectId } = await params;
  const url = new URL(request.url);
  const periodDays = clampPeriodDays(url.searchParams.get("period") ?? undefined);
  const engine = url.searchParams.get("engine");
  const setId = url.searchParams.get("set");

  const actor = { userId: user.id, workspaceId: user.workspaceId, role: user.role };
  try {
    const model = await withWorkspace(user.workspaceId, async () => {
      const db = getDb();
      await assertProjectAccess(db, actor, projectId);
      return loadNeuroDashboard(db, {
        projectId,
        periodDays,
        ...(engine ? { engine } : {}),
        ...(setId ? { setId } : {}),
      });
    });
    return new Response(`\uFEFF${buildNeuroExportCsv(model)}`, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="neuro-dashboard.csv"',
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    if (error instanceof NotFoundError) {
      return Response.json({ error: "not_found" }, { status: 404 });
    }
    throw error;
  }
}

export const GET = withUiApiError("GET /api/projects/[projectId]/neuro-export", GETImpl);
