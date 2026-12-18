import { NextResponse } from "next/server";
import { z } from "zod";
import {
  NotFoundError,
  assertProjectAccess,
  deleteNeuroPromptSet,
  deleteNeuroPrompts,
  getNeuroPromptSet,
  listNeuroPrompts,
  updateNeuroPrompt,
  updateNeuroPromptSet,
  upsertNeuroPrompts,
} from "@seo/db";
import type { Database } from "@seo/db";
import { getDb, withWorkspace } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { withUiApiError } from "@/lib/api-error";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ projectId: string; setId: string }> };

const promptSchema = z.object({
  text: z.string().trim().min(2).max(500),
  intentName: z.string().trim().max(120).nullish(),
  intentTag: z.string().trim().max(60).nullish(),
});

const promptUpdateSchema = z
  .object({
    id: z.string().uuid(),
    text: z.string().trim().min(2).max(500).optional(),
    intentName: z.string().trim().max(120).nullish(),
    intentTag: z.string().trim().max(60).nullish(),
    variations: z.array(z.string().trim().min(1).max(500)).max(50).optional(),
    priority: z.int().min(0).max(1_000_000).optional(),
    status: z.enum(["active", "paused"]).optional(),
  })
  .strict();

const patchBodySchema = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    brand: z.string().trim().min(1).max(200).optional(),
    domain: z.string().trim().max(253).optional(),
    competitors: z.array(z.string().trim().min(1).max(200)).max(50).optional(),
    region: z.string().trim().max(20).nullish(),
    language: z.string().trim().max(10).optional(),
    promptsToAdd: z.array(promptSchema).max(500).default([]),
    promptIdsToRemove: z.array(z.string().uuid()).max(1000).default([]),
    promptUpdates: z.array(promptUpdateSchema).max(100).default([]),
  })
  .strict();

async function loadSet(db: Database, setId: string, projectId: string) {
  const set = await getNeuroPromptSet(db, setId);
  if (!set || set.projectId !== projectId) return null;
  const prompts = await listNeuroPrompts(db, setId, 1000);
  return { ...set, prompts };
}

/** Метаданные набора + добавление/удаление промптов. */
async function PATCHImpl(request: Request, { params }: Context) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { projectId, setId } = await params;

  const body = patchBodySchema.safeParse(await request.json().catch(() => null));
  if (!body.success) {
    return NextResponse.json(
      { error: "invalid", issues: body.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) },
      { status: 400 },
    );
  }

  return await withWorkspace(user.workspaceId, async () => {
    const db = getDb();
    const actor = { userId: user.id, workspaceId: user.workspaceId, role: user.role };
    try {
      await assertProjectAccess(db, actor, projectId);
      const existing = await getNeuroPromptSet(db, setId);
      if (!existing || existing.projectId !== projectId) {
        return NextResponse.json({ error: "Набор не найден" }, { status: 404 });
      }
      if (body.data.promptIdsToRemove.length > 0) {
        await deleteNeuroPrompts(db, setId, body.data.promptIdsToRemove);
      }
      if (body.data.promptsToAdd.length > 0) {
        await upsertNeuroPrompts(db, setId, body.data.promptsToAdd);
      }
      for (const update of body.data.promptUpdates) {
        const { id, ...patch } = update;
        await updateNeuroPrompt(db, setId, id, patch);
      }
      const { name, brand, domain, competitors, region, language } = body.data;
      await updateNeuroPromptSet(db, setId, {
        ...(name !== undefined ? { name } : {}),
        ...(brand !== undefined ? { brand } : {}),
        ...(domain !== undefined ? { domain } : {}),
        ...(competitors !== undefined ? { competitors } : {}),
        ...(region !== undefined ? { region } : {}),
        ...(language !== undefined ? { language } : {}),
      });
      const set = await loadSet(db, setId, projectId);
      return NextResponse.json({ set });
    } catch (error) {
      if (error instanceof NotFoundError) {
        return NextResponse.json({ error: "Проект не найден" }, { status: 404 });
      }
      throw error;
    }
  });
}

/** Удаление набора целиком (промпты, история проверок и агрегаты — каскадом). */
async function DELETEImpl(_request: Request, { params }: Context) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { projectId, setId } = await params;

  return await withWorkspace(user.workspaceId, async () => {
    const db = getDb();
    const actor = { userId: user.id, workspaceId: user.workspaceId, role: user.role };
    try {
      await assertProjectAccess(db, actor, projectId);
      const existing = await getNeuroPromptSet(db, setId);
      if (!existing || existing.projectId !== projectId) {
        return NextResponse.json({ error: "Набор не найден" }, { status: 404 });
      }
      await deleteNeuroPromptSet(db, setId);
      return NextResponse.json({ ok: true });
    } catch (error) {
      if (error instanceof NotFoundError) {
        return NextResponse.json({ error: "Проект не найден" }, { status: 404 });
      }
      throw error;
    }
  });
}

export const PATCH = withUiApiError("PATCH /api/projects/[projectId]/neuro-sets/[setId]", PATCHImpl);
export const DELETE = withUiApiError("DELETE /api/projects/[projectId]/neuro-sets/[setId]", DELETEImpl);
