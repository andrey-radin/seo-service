import { NextResponse } from "next/server";
import {
  countApiRunFindings,
  getApiRun,
  listApiRunFindings,
} from "@seo/db";
import { getDb, withWorkspace } from "@/lib/db";
import { apiErrorResponse, authenticateApiRequest } from "@/lib/api-auth";
import { parsePagination } from "@/lib/api-query";

export const dynamic = "force-dynamic";

/** §26 (F6): находки прогона с пагинацией. */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ runId: string }> },
) {
  const auth = await authenticateApiRequest(request);
  if (!auth.ok) return auth.response;

  const page = parsePagination(new URL(request.url));
  if (!page) {
    return apiErrorResponse(
      "invalid_query",
      400,
      "limit: 1..100, offset: целое ≥ 0.",
      auth.headers,
    );
  }

  const { runId } = await params;
  const result = await withWorkspace(auth.actor.workspaceId, async () => {
    const db = getDb();
    const run = await getApiRun(db, auth.actor, runId);
    if (!run) return null;
    const items = await listApiRunFindings(db, run.id, page.limit, page.offset);
    const total = await countApiRunFindings(db, run.id);
    return { items, total };
  });
  if (!result) {
    return apiErrorResponse("not_found", 404, "Прогон не найден.", auth.headers);
  }
  const { items, total } = result;

  return NextResponse.json(
    {
      data: items,
      pagination: { limit: page.limit, offset: page.offset, total },
    },
    { headers: auth.headers },
  );
}
