import { assertProjectAccess, listAiChecks, NotFoundError, type AiCheckRow } from "@seo/db";
import { uuidSchema } from "@seo/shared";
import { getDb, withWorkspace } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { withUiApiError } from "@/lib/api-error";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ projectId: string }> };

function json(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

const MAX_CHECKS = 500;

export interface NeuroAnswerDto {
  engine: string;
  promptText: string;
  checkedAt: string;
  answerText: string | null;
  sources: AiCheckRow["sources"];
  brandMentions: Record<string, unknown>;
  competitorMentions: Record<string, unknown>;
  siteCited: boolean;
  siteSourcePosition: number | null;
  citationQuality: string;
  sentiment: string | null;
  sentimentScore: number | null;
}

function toDto(row: AiCheckRow): NeuroAnswerDto {
  return {
    engine: row.engine,
    promptText: row.promptText,
    checkedAt: row.checkedAt.toISOString(),
    answerText: row.answerText,
    sources: row.sources,
    brandMentions: row.brandMentions,
    competitorMentions: row.competitorMentions,
    siteCited: row.siteCited,
    siteSourcePosition: row.siteSourcePosition,
    citationQuality: row.citationQuality,
    sentiment: row.sentiment,
    sentimentScore: row.sentimentScore,
  };
}

/** Последний ok-ответ на каждый движок для одного промпта: строки уже свежие сверху. */
export function latestAnswersPerEngine(rows: readonly AiCheckRow[]): NeuroAnswerDto[] {
  const latest = new Map<string, AiCheckRow>();
  for (const row of rows) {
    if (!latest.has(row.engine)) latest.set(row.engine, row);
  }
  return [...latest.values()]
    .map(toDto)
    .sort((left, right) => left.engine.localeCompare(right.engine));
}

/**
 * Спека p1-geo-answers-screen: read-only полные тексты ответов ИИ по промпту.
 * `promptId` обязателен; доступ проверяется по проекту.
 */
async function GETImpl(request: Request, { params }: Context) {
  const user = await getCurrentUser();
  if (!user) return json({ error: "unauthorized" }, 401);
  const { projectId } = await params;
  const promptId = new URL(request.url).searchParams.get("promptId") ?? "";
  if (!uuidSchema.safeParse(promptId).success) {
    return json({ error: "invalid_prompt" }, 400);
  }

  const actor = { userId: user.id, workspaceId: user.workspaceId, role: user.role };
  try {
    const result = await withWorkspace(user.workspaceId, async () => {
      const db = getDb();
      await assertProjectAccess(db, actor, projectId);
      const rows = await listAiChecks(db, {
        projectId,
        promptId,
        statuses: ["ok"],
        limit: MAX_CHECKS,
      });
      return { rows, answers: latestAnswersPerEngine(rows) };
    });
    return json({
      answers: result.answers,
      checks: result.rows.length,
      truncated: result.rows.length >= MAX_CHECKS,
    });
  } catch (error) {
    if (error instanceof NotFoundError) return json({ error: "not_found" }, 404);
    throw error;
  }
}

export const GET = withUiApiError("GET /api/projects/[projectId]/neuro-answers", GETImpl);
