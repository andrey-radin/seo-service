import { assertProjectAccess, getProjectDomain, listAiChecks, NotFoundError } from "@seo/db";
import { aggregateNeuroSources } from "@seo/neuro";
import { getDb, withWorkspace } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { withUiApiError } from "@/lib/api-error";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ projectId: string }> };

function json(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

const DAY_MS = 86_400_000;
const MAX_CHECKS = 2000;

/**
 * Спека neuro-sources-screen: read-only агрегаты цитируемых доменов/URL
 * из `ai_checks` за окно. Фильтры: engine, from/to (YYYY-MM-DD, UTC).
 */
async function GETImpl(request: Request, { params }: Context) {
  const user = await getCurrentUser();
  if (!user) return json({ error: "unauthorized" }, 401);
  const { projectId } = await params;
  const url = new URL(request.url);
  const engine = url.searchParams.get("engine");
  const from = url.searchParams.get("from");
  const to = url.searchParams.get("to");

  const since = from ? new Date(`${from}T00:00:00.000Z`) : new Date(Date.now() - 90 * DAY_MS);
  const until = to ? new Date(`${to}T23:59:59.999Z`) : new Date();
  if (Number.isNaN(since.getTime()) || Number.isNaN(until.getTime())) {
    return json({ error: "invalid_dates" }, 400);
  }

  const actor = { userId: user.id, workspaceId: user.workspaceId, role: user.role };
  try {
    const result = await withWorkspace(user.workspaceId, async () => {
      const db = getDb();
      await assertProjectAccess(db, actor, projectId);
      const domain = await getProjectDomain(db, projectId);
      const rows = await listAiChecks(db, {
        projectId,
        statuses: ["ok"],
        ...(engine ? { engines: [engine] } : {}),
        since,
        until,
        limit: MAX_CHECKS,
      });
      return { domain, aggregate: aggregateNeuroSources(rows, domain ?? "") };
    });
    return json({
      domain: result.domain,
      since: since.toISOString(),
      until: until.toISOString(),
      truncated: result.aggregate.checksTotal >= MAX_CHECKS,
      ...result.aggregate,
      // JSON не сериализует Date → ISO-строки для lastSeen/checkedAt.
      domains: result.aggregate.domains.map((d) => ({
        ...d,
        lastSeen: d.lastSeen.toISOString(),
      })),
      ourCitations: result.aggregate.ourCitations.map((c) => ({
        ...c,
        checkedAt: c.checkedAt.toISOString(),
      })),
    });
  } catch (error) {
    if (error instanceof NotFoundError) return json({ error: "not_found" }, 404);
    throw error;
  }
}

export const GET = withUiApiError("GET /api/projects/[projectId]/neuro-sources", GETImpl);
