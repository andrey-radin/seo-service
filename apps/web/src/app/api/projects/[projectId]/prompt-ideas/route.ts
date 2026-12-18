import { assertProjectAccess, listKeywordSets, listKeywordsBySet, listWordstatFrequencies, NotFoundError } from "@seo/db";
import { buildPromptResearch } from "@seo/neuro";
import { uuidSchema } from "@seo/shared";
import { getDb, withWorkspace } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { withUiApiError } from "@/lib/api-error";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ projectId: string }> };

function json(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

/**
 * GET /api/projects/[projectId]/prompt-ideas?keywordSetId=…&region=213
 * Синхронная генерация промптов из ядра (без LLM и без постановки запуска):
 * превью для добавления в набор промптов.
 */
async function GETImpl(request: Request, { params }: Context) {
  const user = await getCurrentUser();
  if (!user) return json({ error: "unauthorized" }, 401);
  const { projectId } = await params;
  const url = new URL(request.url);
  const keywordSetId = url.searchParams.get("keywordSetId") ?? "";
  if (!uuidSchema.safeParse(keywordSetId).success) return json({ error: "invalid_keyword_set" }, 400);
  const region = (url.searchParams.get("region") ?? "213").slice(0, 32) || "213";
  const brand = url.searchParams.get("brand")?.trim() || null;
  const rawPerCluster = Number(url.searchParams.get("promptsPerCluster") ?? "5");
  const promptsPerCluster = Number.isFinite(rawPerCluster)
    ? Math.min(20, Math.max(1, Math.trunc(rawPerCluster)))
    : 5;

  const actor = { userId: user.id, workspaceId: user.workspaceId, role: user.role };
  try {
    const result = await withWorkspace(user.workspaceId, async () => {
      const db = getDb();
      await assertProjectAccess(db, actor, projectId);
      const phrases = await listKeywordsBySet(db, keywordSetId, projectId, 500);
      const frequencies = await listWordstatFrequencies(db, {
        phrases: phrases.map((row) => row.phrase),
        region,
      });
      const report = buildPromptResearch(projectId, phrases, frequencies, {
        keywordSetId,
        brand,
        region,
        promptsPerCluster,
      });
      return report;
    });
    return json({
      totals: result.totals,
      clusters: result.clusters,
      notes: result.notes,
    });
  } catch (error) {
    if (error instanceof NotFoundError) return json({ error: "not_found" }, 404);
    throw error;
  }
}

/** Список наборов фраз проекта для селектора идей. */
async function listImpl(_request: Request, { params }: Context) {
  const user = await getCurrentUser();
  if (!user) return json({ error: "unauthorized" }, 401);
  const { projectId } = await params;
  const actor = { userId: user.id, workspaceId: user.workspaceId, role: user.role };
  const sets = await withWorkspace(user.workspaceId, async () => {
    const db = getDb();
    await assertProjectAccess(db, actor, projectId);
    return listKeywordSets(db, projectId);
  });
  return json({ sets: sets.map((set) => ({ id: set.id, name: set.name, source: set.source })) });
}

export const GET = withUiApiError(
  "GET /api/projects/[projectId]/prompt-ideas",
  (request: Request, context: Context) => {
    const url = new URL(request.url);
    return url.searchParams.get("keywordSetId")
      ? GETImpl(request, context)
      : listImpl(request, context);
  },
);
