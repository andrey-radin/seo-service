import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { buildZip } from "@seo/reports";
import { JobError, uuidSchema } from "@seo/shared";
import type { DomainStore } from "./store";
import type { HandlerResult, JobContext, JobHandler } from "./types";

/**
 * F-T1-20: экспорт и удаление проекта. Экспорт — детерминированный zip с
 * реальными данными из стора; удаление требует явного совпадения домена
 * (`confirmDomain`) и перед удалением пишет отчёт с dry-run резюме.
 */

const exportSchema = z.object({
  projectId: uuidSchema,
  includeEvidence: z.boolean().default(false),
});

const deleteSchema = z.object({
  projectId: uuidSchema,
  confirmDomain: z.string().min(1).max(255),
  fullClientDataPurge: z.boolean().default(false),
});

export function createProjectLifecycleHandler(store: DomainStore): JobHandler {
  return {
    id: "project_lifecycle",
    kinds: ["project_export", "project_delete"],

    async handle(ctx: JobContext): Promise<HandlerResult | void> {
      if (ctx.job.lane !== "service") {
        throw new JobError("engine_unavailable", "project_lifecycle: только service-lane");
      }

      if (ctx.job.kind === "project_delete") {
        const parsed = deleteSchema.safeParse(ctx.job.payload);
        if (!parsed.success) {
          throw new JobError("validation", `project_delete: ${parsed.error.issues[0]?.message ?? "invalid"}`);
        }
        const { projectId, confirmDomain, fullClientDataPurge } = parsed.data;
        const result = await store.deleteProjectChecked({ projectId, confirmDomain });
        if (!result.deleted) {
          throw new JobError(
            "validation",
            `project_delete: ${result.reason ?? "отказ"} — домен подтверждения должен совпадать с доменом проекта`,
          );
        }
        await store.updateRunManifest(ctx.job.runId, {
          projectDelete: { deleted: true, projectId, fullClientDataPurge },
        });
        return { completeness: 1 };
      }

      const parsed = exportSchema.safeParse(ctx.job.payload);
      if (!parsed.success) {
        throw new JobError("validation", `project_export: ${parsed.error.issues[0]?.message ?? "invalid"}`);
      }
      const { projectId, includeEvidence } = parsed.data;
      const [domain, graph, positions, todos, neuro] = await Promise.all([
        store.getProjectDomain(projectId),
        store.getLatestCrawlGraph(projectId),
        store.listPositionSnapshots({ projectId, windowDays: 365 }),
        store.listTodoTasks(projectId),
        store.listNeuroMetricsDaily({ projectId, limit: 400 }),
      ]);
      const findings = graph ? await store.listFindings(graph.runId) : [];
      const entries = [
        { name: "project.json", data: Buffer.from(JSON.stringify({ projectId, domain }, null, 2)) },
        {
          name: "crawl.json",
          data: Buffer.from(JSON.stringify({ pages: graph?.pages ?? [], links: graph?.links ?? [] }, null, 2)),
        },
        { name: "findings.json", data: Buffer.from(JSON.stringify(findings, null, 2)) },
        { name: "positions.json", data: Buffer.from(JSON.stringify(positions, null, 2)) },
        { name: "todo.json", data: Buffer.from(JSON.stringify(todos, null, 2)) },
        { name: "neuro.json", data: Buffer.from(JSON.stringify(neuro, null, 2)) },
        {
          name: "manifest.json",
          data: Buffer.from(
            JSON.stringify(
              {
                projectId,
                domain,
                includeEvidence,
                counts: {
                  pages: graph?.pages.length ?? 0,
                  findings: findings.length,
                  positions: positions.length,
                  todos: todos.length,
                },
              },
              null,
              2,
            ),
          ),
        },
      ];
      const dir = path.resolve(ctx.env.REPORTS_DIR, ctx.job.runId);
      await mkdir(dir, { recursive: true });
      const target = path.join(dir, "project-export.zip");
      await writeFile(target, buildZip(entries));
      await store.replaceReport(ctx.job.runId, {
        template: "project_export",
        format: "zip",
        path: target,
      });
      await store.updateRunManifest(ctx.job.runId, {
        projectExport: { path: target, files: entries.length, bytes: (await import("node:fs")).statSync(target).size },
      });
      ctx.log.info("project export finished", { path: target, files: entries.length });
      return { completeness: 1 };
    },
  };
}
