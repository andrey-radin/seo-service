import { NextResponse } from "next/server";
import {
  countApiRunFindings,
  getApiRun,
  listRunScores,
} from "@seo/db";
import { getDb, withWorkspace } from "@/lib/db";
import { apiErrorResponse, authenticateApiRequest } from "@/lib/api-auth";

export const dynamic = "force-dynamic";

/** §26 (F6): прогон, счётчики находок и оценки (без `manifest`). */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ runId: string }> },
) {
  const auth = await authenticateApiRequest(request);
  if (!auth.ok) return auth.response;

  const { runId } = await params;
  const result = await withWorkspace(auth.actor.workspaceId, async () => {
    const db = getDb();
    const run = await getApiRun(db, auth.actor, runId);
    if (!run) return null;
    const findingsCount = await countApiRunFindings(db, run.id);
    const scores = await listRunScores(db, run.id);
    return { ...run, findingsCount, scores };
  });
  if (!result) {
    return apiErrorResponse("not_found", 404, "Прогон не найден.", auth.headers);
  }
  return NextResponse.json(
    { data: result },
    { headers: auth.headers },
  );
}
