import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  ForbiddenError,
  NotFoundError,
  assertProjectAccess,
  countApiProjectRuns,
  countApiProjects,
  countApiRunFindings,
  getApiProject,
  getApiRun,
  listApiProjectRuns,
  listApiProjects,
  listApiRunFindings,
  listKeywordsBySet,
  listNeuroMetricsDaily,
  listProjectKeywordSets,
  listRunScores,
  type Actor,
} from "@seo/db";
import { getDb, withWorkspace } from "../db";

/**
 * Спека mcp-server (P2, read-only): MCP-инструменты чтения поверх тех же
 * repo-функций, что и REST v1. Write-операций нет — постановка прогонов,
 * кредиты и изменения проекта через MCP не предусмотрены.
 *
 * Аутентификация — на уровне route (`authenticateApiRequest`, scope read +
 * rate-limit на ключ), сюда приходит уже проверенный Actor.
 */

const SERVER_INFO = { name: "seo-service", version: "1.0.0" } as const;

const paginationShape = {
  limit: z.number().int().min(1).max(100).optional(),
  offset: z.number().int().min(0).optional(),
};

function text(data: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(data) }] };
}

function failure(message: string) {
  return { content: [{ type: "text" as const, text: message }], isError: true as const };
}

function errorText(error: unknown): string {
  if (error instanceof NotFoundError || error instanceof ForbiddenError) {
    return "not_found: объект не найден или недоступен.";
  }
  return error instanceof Error ? error.message : "internal_error";
}

async function guard<T>(fn: () => Promise<T>) {
  try {
    return { ok: true as const, value: await fn() };
  } catch (error) {
    return { ok: false as const, error: errorText(error) };
  }
}

export function buildMcpServer(actor: Actor): McpServer {
  const server = new McpServer(SERVER_INFO, {
    instructions:
      "Read-only доступ к SEO-сервису: проекты, прогоны, находки, скоры, семантика, нейро-метрики. Для изменений используйте веб-интерфейс.",
  });

  server.registerTool(
    "list_projects",
    {
      title: "Список проектов",
      description: "Проекты, доступные владельцу API-ключа (admin видит весь workspace).",
      inputSchema: paginationShape,
    },
    async ({ limit = 50, offset = 0 }) =>
      guard(async () =>
        withWorkspace(actor.workspaceId, async () => {
          const db = getDb();
          const [items, total] = await Promise.all([
            listApiProjects(db, actor, limit, offset),
            countApiProjects(db, actor),
          ]);
          return { items, pagination: { limit, offset, total } };
        }),
      ).then((r) => (r.ok ? text(r.value) : failure(r.error))),
  );

  server.registerTool(
    "get_project",
    {
      title: "Проект",
      description: "Один проект по id (id берётся из list_projects).",
      inputSchema: { projectId: z.string().uuid() },
    },
    async ({ projectId }) =>
      guard(async () =>
        withWorkspace(actor.workspaceId, async () => ({
          project: await getApiProject(getDb(), actor, projectId),
        })),
      ).then((r) => (r.ok ? text(r.value) : failure(r.error))),
  );

  server.registerTool(
    "list_runs",
    {
      title: "Прогоны проекта",
      description: "Запуски инструментов/пайплайнов проекта: статус, кредиты, даты. id прогона нужен для list_findings/get_scores.",
      inputSchema: {
        projectId: z.string().uuid(),
        ...paginationShape,
      },
    },
    async ({ projectId, limit = 20, offset = 0 }) =>
      guard(async () =>
        withWorkspace(actor.workspaceId, async () => {
          const db = getDb();
          await assertProjectAccess(db, actor, projectId);
          const [items, total] = await Promise.all([
            listApiProjectRuns(db, projectId, limit, offset),
            countApiProjectRuns(db, projectId),
          ]);
          return { items, pagination: { limit, offset, total } };
        }),
      ).then((r) => (r.ok ? text(r.value) : failure(r.error))),
  );

  server.registerTool(
    "get_run",
    {
      title: "Прогон",
      description: "Один прогон по id: kind, toolId, статус, кредиты, деградации.",
      inputSchema: { runId: z.string().uuid() },
    },
    async ({ runId }) =>
      guard(async () =>
        withWorkspace(actor.workspaceId, async () => ({
          run: await getApiRun(getDb(), actor, runId),
        })),
      ).then((r) => (r.ok ? text(r.value) : failure(r.error))),
  );

  server.registerTool(
    "list_findings",
    {
      title: "Находки прогона",
      description: "SEO-находки прогона: ruleId, severity, url, evidenceRefs. Пагинация limit/offset.",
      inputSchema: {
        runId: z.string().uuid(),
        ...paginationShape,
      },
    },
    async ({ runId, limit = 100, offset = 0 }) =>
      guard(async () =>
        withWorkspace(actor.workspaceId, async () => {
          const db = getDb();
          const run = await getApiRun(db, actor, runId);
          if (!run) return { items: [], pagination: { limit, offset, total: 0 } };
          const [items, total] = await Promise.all([
            listApiRunFindings(db, run.id, limit, offset),
            countApiRunFindings(db, run.id),
          ]);
          return { items, pagination: { limit, offset, total } };
        }),
      ).then((r) => (r.ok ? text(r.value) : failure(r.error))),
  );

  server.registerTool(
    "get_scores",
    {
      title: "Скоры прогона",
      description: "Оценки прогона: kind (seo/geo/…), scope, url, value, scoringVersion.",
      inputSchema: { runId: z.string().uuid() },
    },
    async ({ runId }) =>
      guard(async () =>
        withWorkspace(actor.workspaceId, async () => {
          const db = getDb();
          const run = await getApiRun(db, actor, runId);
          if (!run) return { scores: [] };
          return { scores: await listRunScores(db, run.id) };
        }),
      ).then((r) => (r.ok ? text(r.value) : failure(r.error))),
  );

  server.registerTool(
    "list_keywords",
    {
      title: "Семантика проекта",
      description:
        "Без keywordSetId — список наборов фраз с количеством. С keywordSetId — фразы набора (phrase, region, engine, device).",
      inputSchema: {
        projectId: z.string().uuid(),
        keywordSetId: z.string().uuid().optional(),
        limit: z.number().int().min(1).max(5_000).optional(),
      },
    },
    async ({ projectId, keywordSetId, limit = 1_000 }) =>
      guard(async () =>
        withWorkspace(actor.workspaceId, async () => {
          const db = getDb();
          await assertProjectAccess(db, actor, projectId);
          if (keywordSetId) {
            return {
              setId: keywordSetId,
              keywords: await listKeywordsBySet(db, keywordSetId, projectId, limit),
            };
          }
          return { sets: await listProjectKeywordSets(db, projectId) };
        }),
      ).then((r) => (r.ok ? text(r.value) : failure(r.error))),
  );

  server.registerTool(
    "get_neuro_metrics",
    {
      title: "Нейро-метрики",
      description:
        "Дневные агрегаты нейро-видимости по движкам: mention/citation rate, sentiment, проверки. since — дата YYYY-MM-DD (по умолчанию 30 дней назад).",
      inputSchema: {
        projectId: z.string().uuid(),
        since: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        engines: z.array(z.string()).optional(),
        limit: z.number().int().min(1).max(5_000).optional(),
      },
    },
    async ({ projectId, since, engines, limit = 500 }) =>
      guard(async () =>
        withWorkspace(actor.workspaceId, async () => {
          const db = getDb();
          await assertProjectAccess(db, actor, projectId);
          const sinceDate =
            since ??
            new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);
          return {
            metrics: await listNeuroMetricsDaily(db, {
              projectId,
              since: sinceDate,
              ...(engines && engines.length > 0 ? { engines } : {}),
              limit,
            }),
          };
        }),
      ).then((r) => (r.ok ? text(r.value) : failure(r.error))),
  );

  return server;
}
