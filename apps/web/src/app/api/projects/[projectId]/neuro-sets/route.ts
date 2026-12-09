import { NextResponse } from "next/server";
import { z } from "zod";
import {
  NotFoundError,
  assertProjectAccess,
  createNeuroPromptSet,
  getProjectDomain,
  listNeuroPromptSets,
  listNeuroPrompts,
  upsertNeuroPrompts,
} from "@seo/db";
import { getDb, withWorkspace } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { withUiApiError } from "@/lib/api-error";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ projectId: string }> };

const promptSchema = z.object({
  text: z.string().trim().min(2).max(500),
  intentName: z.string().trim().max(120).nullish(),
  intentTag: z.string().trim().max(60).nullish(),
});

const createBodySchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    brand: z.string().trim().min(1).max(200),
    domain: z.string().trim().max(253).optional(),
    competitors: z.array(z.string().trim().min(1).max(200)).max(50).default([]),
    region: z.string().trim().max(20).nullish(),
    language: z.string().trim().max(10).default("ru"),
    prompts: z.array(promptSchema).max(500).default([]),
  })
  .strict();

async function authorize() {
  const user = await getCurrentUser();
  if (!user) return { error: NextResponse.json({ error: "unauthorized" }, { status: 401 }) };
  const actor = { userId: user.id, workspaceId: user.workspaceId, role: user.role };
  return { user, actor };
}

/** Наборы GEO-промптов проекта со списком промптов в каждом. */
async function GETImpl(_request: Request, { params }: Context) {
  const auth = await authorize();
  if ("error" in auth) return auth.error;
  const { projectId } = await params;

  return await withWorkspace(auth.user.workspaceId, async () => {
    const db = getDb();
    try {
      await assertProjectAccess(db, auth.actor, projectId);
    } catch (error) {
      if (error instanceof NotFoundError) {
        return NextResponse.json({ error: "Проект не найден" }, { status: 404 });
      }
      throw error;
    }
    const sets = await listNeuroPromptSets(db, projectId);
    const withPrompts = await Promise.all(
      sets.map(async (set) => ({
        ...set,
        prompts: await listNeuroPrompts(db, set.id, 1000),
      })),
    );
    return NextResponse.json({ sets: withPrompts });
  });
}

/** Создать именованный набор: бренд, конкуренты и стартовые промпты. */
async function POSTImpl(request: Request, { params }: Context) {
  const auth = await authorize();
  if ("error" in auth) return auth.error;
  const { projectId } = await params;

  const body = createBodySchema.safeParse(await request.json().catch(() => null));
  if (!body.success) {
    return NextResponse.json(
      { error: "invalid", issues: body.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) },
      { status: 400 },
    );
  }

  return await withWorkspace(auth.user.workspaceId, async () => {
    const db = getDb();
    try {
      await assertProjectAccess(db, auth.actor, projectId);
      const domain =
        body.data.domain ??
        (await getProjectDomain(db, projectId)) ??
        "";
      if (!domain) {
        return NextResponse.json({ error: "domain_required" }, { status: 400 });
      }
      const setId = await createNeuroPromptSet(db, {
        projectId,
        name: body.data.name,
        brand: body.data.brand,
        domain,
        competitors: body.data.competitors,
        region: body.data.region ?? null,
        language: body.data.language,
      });
      if (body.data.prompts.length > 0) {
        await upsertNeuroPrompts(db, setId, body.data.prompts);
      }
      const set = (await listNeuroPromptSets(db, projectId)).find((s) => s.id === setId);
      const prompts = await listNeuroPrompts(db, setId, 1000);
      return NextResponse.json({ set: { ...set, prompts } }, { status: 201 });
    } catch (error) {
      if (error instanceof NotFoundError) {
        return NextResponse.json({ error: "Проект не найден" }, { status: 404 });
      }
      throw error;
    }
  });
}

export const GET = withUiApiError("GET /api/projects/[projectId]/neuro-sets", GETImpl);
export const POST = withUiApiError("POST /api/projects/[projectId]/neuro-sets", POSTImpl);
