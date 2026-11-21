import { NextResponse } from "next/server";
import { z } from "zod";
import {
  LLM_AVAILABLE_VIA,
  LLM_BILLING,
  LLM_POLICY_MODES,
  LLM_TASKS,
  createLlmProvider,
} from "@seo/llm";
import {
  LlmSettingError,
  deleteLlmSetting,
  decideForModel,
  emitNotification,
  getLlmModel,
  getLlmPolicy,
  listLlmModels,
  mergeCatalogFacts,
  policyConfigOf,
  setLlmModelEnabled,
  setLlmModelFacts,
  setLlmPolicy,
  setLlmSetting,
  syncLlmCatalog,
  writeAuditLog,
} from "@seo/db";
import { getDb } from "@/lib/db";
import { serverEnv } from "@/lib/server-env";
import { getCurrentUser } from "@/lib/session";

export const dynamic = "force-dynamic";

/**
 * §9.1–§9.9: админские действия над каталогом LLM.
 *
 * Только `admin`: каталог и политика влияют на то, какие данные уходят
 * провайдеру. Каждое изменение пишется в `audit_log` — включая включение
 * модели, которая обучается на данных (§9.4).
 */

const factsSchema = z.object({
  trainsOnData: z.boolean().optional(),
  retentionDays: z.number().int().min(0).nullable().optional(),
  regionRestrictions: z.array(z.string().min(2).max(8)).max(50).optional(),
  billing: z.enum(LLM_BILLING).optional(),
  availableVia: z.enum(LLM_AVAILABLE_VIA).optional(),
});

const bodySchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("sync") }),
  z.object({
    action: z.literal("toggle"),
    modelId: z.string().min(1).max(200),
    enabled: z.boolean(),
    /** Подтверждение для модели, обучающейся на данных (§9.4). */
    confirmTraining: z.boolean().optional(),
  }),
  z.object({
    action: z.literal("facts"),
    modelId: z.string().min(1).max(200),
    facts: factsSchema,
  }),
  z.object({
    action: z.literal("setting"),
    task: z.enum(LLM_TASKS),
    modelId: z.string().min(1).max(200),
    fallback: z.array(z.string().min(1).max(200)).max(10).optional(),
  }),
  z.object({ action: z.literal("setting.delete"), task: z.enum(LLM_TASKS) }),
  z.object({
    action: z.literal("policy"),
    mode: z.enum(LLM_POLICY_MODES),
    perModelOverrides: z.record(z.string(), z.record(z.string(), z.boolean())).optional(),
  }),
]);

function clientIp(request: Request): string | null {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0]?.trim() ?? null;
  return null;
}

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (user.role !== "admin") return NextResponse.json({ error: "forbidden" }, { status: 403 });

  const db = getDb();
  const [models, policy] = await Promise.all([listLlmModels(db), getLlmPolicy(db, user.workspaceId)]);
  return NextResponse.json({
    models,
    policy,
    decisions: Object.fromEntries(
      models.map((model) => [model.id, decideForModel(model, policyConfigOf(policy))]),
    ),
  });
}

export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (user.role !== "admin") return NextResponse.json({ error: "forbidden" }, { status: 403 });

  const body = await request.json().catch(() => null);
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "некорректный запрос",
        issues: parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`),
      },
      { status: 400 },
    );
  }

  const db = getDb();
  const ip = clientIp(request);
  const input = parsed.data;

  try {
    if (input.action === "sync") {
      const env = serverEnv();
      // Без LLM_MODEL синхронизировать каталог бессмысленно: непонятно, что
      // считать моделью по умолчанию, и уведомление о дрейфе было бы ложным.
      if (!env.LLM_MODEL) {
        return NextResponse.json(
          { error: "LLM_MODEL не задан: нечего считать моделью по умолчанию" },
          { status: 400 },
        );
      }
      const provider = createLlmProvider(env);
      const listed = await provider.listModels();
      const known = await listLlmModels(db);

      // Курируемые факты (privacy/region/billing) провайдер не отдаёт: уже
      // известные значения сохраняем, новые модели получают консервативный
      // дефолт — «обучается» неизвестно, поэтому выключены до курирования.
      const result = await syncLlmCatalog(db, {
        models: mergeCatalogFacts(known, listed),
        defaultModel: env.LLM_MODEL,
      });

      // Новые модели выключены до того, как админ подтвердит факты: включать
      // модель с неизвестным режимом данных автоматически нельзя (§9.4).
      const knownIds = new Set(known.map((row) => row.id));
      for (const model of listed) {
        if (!knownIds.has(model.id)) {
          await setLlmModelEnabled(db, { modelId: model.id, enabled: false });
        }
      }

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

      return NextResponse.json({
        ok: true,
        upserted: result.upserted,
        drift: result.drift,
        notification: result.notification,
      });
    }

    if (input.action === "toggle") {
      const before = await getLlmModel(db, input.modelId);
      if (!before) return NextResponse.json({ error: "модели нет в каталоге" }, { status: 404 });

      if (input.enabled && before.trainsOnData && !input.confirmTraining) {
        return NextResponse.json(
          {
            error:
              "модель обучается на переданных данных: включение требует явного подтверждения (§9.4)",
            requiresConfirmation: true,
          },
          { status: 409 },
        );
      }

      const { after } = await setLlmModelEnabled(db, {
        modelId: input.modelId,
        enabled: input.enabled,
      });

      await writeAuditLog(db, {
        userId: user.id,
        action: input.enabled ? "llm.model.enable" : "llm.model.disable",
        target: `llm_model:${input.modelId}`,
        ip,
        meta: { trainsOnData: before.trainsOnData, retentionDays: before.retentionDays },
      });

      return NextResponse.json({ ok: true, model: after });
    }

    if (input.action === "facts") {
      const model = await setLlmModelFacts(db, { modelId: input.modelId, ...input.facts });
      await writeAuditLog(db, {
        userId: user.id,
        action: "llm.model.facts",
        target: `llm_model:${input.modelId}`,
        ip,
        meta: { ...input.facts },
      });
      return NextResponse.json({ ok: true, model });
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

    if (input.action === "setting.delete") {
      const removed = await deleteLlmSetting(db, {
        workspaceId: user.workspaceId,
        task: input.task,
      });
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
    }

    const policy = await setLlmPolicy(db, {
      workspaceId: user.workspaceId,
      mode: input.mode,
      ...(input.perModelOverrides ? { perModelOverrides: input.perModelOverrides } : {}),
    });
    await writeAuditLog(db, {
      userId: user.id,
      action: "llm.policy.update",
      target: `workspace:${user.workspaceId}`,
      ip,
      meta: { mode: policy.mode, version: policy.version },
    });
    return NextResponse.json({ ok: true, policy });
  } catch (error) {
    if (error instanceof LlmSettingError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    return NextResponse.json(
      {
        error: "не удалось выполнить действие",
        detail: error instanceof Error ? error.message : String(error),
      },
      { status: 500 },
    );
  }
}
