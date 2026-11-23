import { NextResponse } from "next/server";
import {
  ForbiddenError,
  NotFoundError,
  countApiProjectRuns,
  getApiProject,
  listApiProjectRuns,
} from "@seo/db";
import { getDb } from "@/lib/db";
import { apiErrorResponse, authenticateApiRequest } from "@/lib/api-auth";
import { parsePagination } from "@/lib/api-query";

export const dynamic = "force-dynamic";

/** §26 (F6): прогоны проекта без `manifest` (там входы других инструментов). */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ projectId: string }> },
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

  const { projectId } = await params;
  const db = getDb();

  try {
    const project = await getApiProject(db, auth.actor, projectId);
    if (!project) {
      return apiErrorResponse("not_found", 404, "Проект не найден.", auth.headers);
    }

    const [items, total] = await Promise.all([
      listApiProjectRuns(db, project.id, page.limit, page.offset),
      countApiProjectRuns(db, project.id),
    ]);

    return NextResponse.json(
      {
        data: items,
        pagination: { limit: page.limit, offset: page.offset, total },
      },
      { headers: auth.headers },
    );
  } catch (error) {
    if (error instanceof NotFoundError || error instanceof ForbiddenError) {
      return apiErrorResponse("not_found", 404, "Проект не найден.", auth.headers);
    }
    throw error;
  }
}
