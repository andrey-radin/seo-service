import { NextResponse } from "next/server";
import { z } from "zod";
import { LLM_COMPLEX_TASKS, LLM_SIMPLE_TASKS, LLM_TASKS, createLlmProvider } from "@seo/llm";
import {
  LlmSettingError,
  deleteLlmSetting,
  emitNotification,
  getLlmModel,
  listLlmModels,
  listLlmSettings,
  mergeCatalogFacts,
  setLlmModelEnabled,
  setLlmSetting,
  syncLlmCatalog,
  writeAuditLog,
} from "@seo/db";
import { getDb, withWorkspace } from "@/lib/db";
import { serverEnv } from "@/lib/server-env";
import { getCurrentUser } from "@/lib/session";
import { withUiApiError } from "@/lib/api-error";

export const dynamic = "force-dynamic";

const bodySchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("sync") }),
  z.object({
    action: z.literal("preset"),
    complexModel: z.string().min(1).max(200),
    simpleModel: z.string().min(1).max(200),
  }),
  z.object({ action: z.literal("toggle"), modelId: z.string().min(1).max(200), enabled: z.boolean() }),
  z.object({
    action: z.literal("setting"),
    task: z.enum(LLM_TASKS),
    modelId: z.string().min(1).max(200),
    fallback: z.array(z.string().min(1).max(200)).max(10).optional(),
  }),
  z.object({ action: z.literal("setting.delete"), task: z.enum(LLM_TASKS) }),
]);

function clientIp(request: Request): string | null {
  const forwarded = request.headers.get("x-forwarded-for");
  return forwarded ? forwarded.split(",")[0]?.trim() ?? null : null;
}

async function GETImpl() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (user.role !== "admin") return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const models = await withWorkspace(user.workspaceId, () => listLlmModels(getDb()));
  return NextResponse.json({ models });
}

async function POSTImpl(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (user.role !== "admin") return NextResponse.json({ error: "forbidden" }, { status: 403 });

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({
      error: "некорректный запрос",
      issues: parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`),
    }, { status: 400 });
  }
  const input = parsed.data;
  const ip = clientIp(request);

  return withWorkspace(user.workspaceId, async () => {
    const db = getDb();
    try {
      if (input.action === "preset") {
        const existing = await listLlmSettings(db, user.workspaceId);
        const fallbackByTask = new Map(existing.map((setting) => [setting.task, setting.fallback]));
        const assignments = [
          ...LLM_COMPLEX_TASKS.map((task) => ({ task, modelId: input.complexModel })),
          ...LLM_SIMPLE_TASKS.map((task) => ({ task, modelId: input.simpleModel })),
        ];
        for (const assignment of assignments) {
          await setLlmSetting(db, {
            workspaceId: user.workspaceId,
            ...assignment,
            fallback: fallbackByTask.get(assignment.task) ?? [],
          });
        }
        await writeAuditLog(db, {
          userId: user.id,
          action: "llm.preset.apply",
          target: `workspace:${user.workspaceId}`,
          ip,
          meta: { complexModel: input.complexModel, simpleModel: input.simpleModel, tasks: assignments.map((entry) => entry.task) },
        });
        return NextResponse.json({ ok: true, applied: assignments.length });
      }

      if (input.action === "sync") {
        const env = serverEnv();
        const defaultModel = env.LLM_MODEL ?? env.OPENCODE_GO_MODEL;
        if (!defaultModel) return NextResponse.json({ error: "модель по умолчанию не задана" }, { status: 400 });
        const listed = await createLlmProvider(env).listModels();
        const known = await listLlmModels(db);
        const result = await syncLlmCatalog(db, {
          models: mergeCatalogFacts(known, listed),
          defaultModel,
        });
        if (result.notification) {
          await emitNotification(db, {
            userId: user.id,
            kind: result.notification.kind,
            severity: result.notification.severity,
            titleRu: result.notification.titleRu,
            bodyRu: result.notification.bodyRu,
            entityType: result.notification.entityType,
            entityId: result.notification.entityId,
            actionRequired: result.notification.actionRequired,
          });
        }
        await writeAuditLog(db, {
          userId: user.id,
          action: "llm.catalog.sync",
          target: "llm_models",
          ip,
          meta: {
            upserted: result.upserted,
            added: result.drift.added,
            removed: result.drift.removed,
            defaultMissing: result.drift.defaultMissing,
          },
        });
        return NextResponse.json({ ok: true, upserted: result.upserted, drift: result.drift, notification: result.notification });
      }

      if (input.action === "toggle") {
        const before = await getLlmModel(db, input.modelId);
        if (!before) return NextResponse.json({ error: "модели нет в каталоге" }, { status: 404 });
        const { after } = await setLlmModelEnabled(db, { modelId: input.modelId, enabled: input.enabled });
        await writeAuditLog(db, {
          userId: user.id,
          action: input.enabled ? "llm.model.enable" : "llm.model.disable",
          target: `llm_model:${input.modelId}`,
          ip,
          meta: {},
        });
        return NextResponse.json({ ok: true, model: after });
      }

      if (input.action === "setting") {
        const setting = await setLlmSetting(db, {
          workspaceId: user.workspaceId,
          task: input.task,
          modelId: input.modelId,
          ...(input.fallback ? { fallback: input.fallback } : {}),
        });
        await writeAuditLog(db, {
          userId: user.id,
          action: "llm.setting.update",
          target: `workspace:${user.workspaceId}`,
          ip,
          meta: { ...setting },
        });
        return NextResponse.json({ ok: true, setting });
      }

      const removed = await deleteLlmSetting(db, { workspaceId: user.workspaceId, task: input.task });
      if (removed) {
        await writeAuditLog(db, {
          userId: user.id,
          action: "llm.setting.delete",
          target: `workspace:${user.workspaceId}`,
          ip,
          meta: { task: input.task },
        });
      }
      return NextResponse.json({ ok: true, removed });
    } catch (error) {
      if (error instanceof LlmSettingError) return NextResponse.json({ error: error.message }, { status: 400 });
      return NextResponse.json({ error: "не удалось выполнить действие" }, { status: 500 });
    }
  });
}

export const GET = withUiApiError("GET /api/admin/llm", GETImpl);
export const POST = withUiApiError("POST /api/admin/llm", POSTImpl);
