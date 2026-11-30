import { NextResponse } from "next/server";
import { countApiProjects, listApiProjects } from "@seo/db";
import { getDb, withWorkspace } from "@/lib/db";
import { apiErrorResponse, authenticateApiRequest } from "@/lib/api-auth";
import { parsePagination } from "@/lib/api-query";

export const dynamic = "force-dynamic";

/** §26 (F6): проекты, доступные владельцу ключа (admin видит workspace). */
export async function GET(request: Request) {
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

  const [items, total] = await withWorkspace(auth.actor.workspaceId, async () => {
    const db = getDb();
    const items = await listApiProjects(db, auth.actor, page.limit, page.offset);
    const total = await countApiProjects(db, auth.actor);
    return [items, total] as const;
  });

  return NextResponse.json(
    {
      data: items,
      pagination: { limit: page.limit, offset: page.offset, total },
    },
    { headers: auth.headers },
  );
}
