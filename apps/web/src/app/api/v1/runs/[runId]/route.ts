import { NextResponse } from "next/server";
import {
  countApiRunFindings,
  getApiRun,
  listRunScores,
} from "@seo/db";
import { getDb } from "@/lib/db";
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
  const db = getDb();
  const run = await getApiRun(db, auth.actor, runId);
  if (!run) {
    return apiErrorResponse("not_found", 404, "Прогон не найден.", auth.headers);
  }

  const [findingsCount, scores] = await Promise.all([
    countApiRunFindings(db, run.id),
    listRunScores(db, run.id),
  ]);

  return NextResponse.json(
    { data: { ...run, findingsCount, scores } },
    { headers: auth.headers },
  );
}
