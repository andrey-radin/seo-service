import { readFile } from "node:fs/promises";
import { z } from "zod";
import { parseTopvisorCsv, type TopvisorPositionRow } from "@seo/importers";
import { JobError, uuidSchema } from "@seo/shared";
import type { DomainStore } from "./store";
import type { HandlerResult, JobContext, JobHandler } from "./types";

/**
 * F-T1-01/02: обработчики импорта файлов. Файл загружается через
 * `POST /api/import-files`, в джобу приходит только `importFileId` — путь
 * берётся из БД, а не из пользовательского ввода (§8: import-safety).
 */

const fileSchema = z.object({ importFileId: uuidSchema });
const baseSchema = z.object({
  projectId: uuidSchema,
  files: z.array(fileSchema).min(1).max(10),
});

function splitLines(text: string): string[] {
  return text
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .map((line) => line.split(/[,;\t]/)[0]?.trim() ?? "")
    .filter((line) => line.length > 0 && !line.startsWith("#"));
}

async function readImportFile(
  store: DomainStore,
  importFileId: string,
): Promise<{ id: string; projectId: string; kind: string; originalName: string; text: string }> {
  const file = await store.getImportFile(importFileId);
  if (!file || file.path === null) {
    throw new JobError("validation", `import: файл ${importFileId} не найден`);
  }
  let text: string;
  try {
    text = await readFile(file.path, "utf8");
  } catch (error) {
    throw new JobError(
      "source_unavailable",
      `import: не удалось прочитать файл: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return { ...file, text };
}

export function createGenericImportHandler(store: DomainStore): JobHandler {
  return {
    id: "generic_import",
    kinds: ["generic_import"],

    async handle(ctx: JobContext): Promise<HandlerResult | void> {
      if (ctx.job.lane !== "service") {
        throw new JobError("engine_unavailable", "generic_import: только service-lane");
      }
      const payload = baseSchema
        .extend({
          kind: z.enum(["keywords", "urls", "generic"]),
          keywordSetName: z.string().max(200).nullish(),
          minusWords: z.array(z.string()).max(500).default([]),
        })
        .safeParse(ctx.job.payload);
      if (!payload.success) {
        throw new JobError("validation", `generic_import: ${payload.error.issues[0]?.message ?? "invalid"}`);
      }
      const { projectId, kind, minusWords } = payload.data;
      const all: string[] = [];
      const files: Array<{ name: string; rows: number }> = [];

      for (const ref of payload.data.files) {
        const file = await readImportFile(store, ref.importFileId);
        if (file.projectId !== projectId) {
          throw new JobError("validation", "generic_import: файл принадлежит другому проекту");
        }
        const rows = splitLines(file.text).filter(
          (row) => !minusWords.some((word) => row.toLowerCase().includes(word.toLowerCase())),
        );
        all.push(...rows);
        files.push({ name: file.originalName, rows: rows.length });
        await store.updateImportFileStats(file.id, {
          rowsTotal: splitLines(file.text).length,
          rowsOk: rows.length,
          rowsError: splitLines(file.text).length - rows.length,
          status: "parsed",
        });
      }

      let setId: string | null = null;
      if (kind === "keywords" && all.length > 0) {
        const saved = await store.saveKeywordSet({
          projectId,
          name: payload.data.keywordSetName ?? `Импорт:${new Date().toISOString().slice(0, 10)}`,
          source: "import",
          keywords: all.map((phrase) => ({ phrase })),
        });
        setId = saved.setId;
      }

      await store.updateRunManifest(ctx.job.runId, {
        genericImport: { kind, files, rows: all.length, keywordSetId: setId, preview: all.slice(0, 20) },
      });
      ctx.log.info("generic import finished", { kind, rows: all.length, setId });
      return { completeness: all.length > 0 ? 1 : 0 };
    },
  };
}

export function createTopvisorImportHandler(store: DomainStore): JobHandler {
  return {
    id: "topvisor_import",
    kinds: ["topvisor_import"],

    async handle(ctx: JobContext): Promise<HandlerResult | void> {
      if (ctx.job.lane !== "service") {
        throw new JobError("engine_unavailable", "topvisor_import: только service-lane");
      }
      const payload = baseSchema
        .extend({
          defaults: z
            .object({
              date: z.string().optional(),
              engine: z.string().optional(),
              region: z.string().optional(),
              device: z.enum(["desktop", "mobile", "tablet"]).optional(),
            })
            .default({}),
          dryRun: z.boolean().default(false),
        })
        .safeParse(ctx.job.payload);
      if (!payload.success) {
        throw new JobError("validation", `topvisor_import: ${payload.error.issues[0]?.message ?? "invalid"}`);
      }
      const { projectId, defaults, dryRun } = payload.data;
      const rows: TopvisorPositionRow[] = [];
      const files: Array<{ name: string; rows: number }> = [];

      for (const ref of payload.data.files) {
        const file = await readImportFile(store, ref.importFileId);
        if (file.projectId !== projectId) {
          throw new JobError("validation", "topvisor_import: файл принадлежит другому проекту");
        }
        const parsed = parseTopvisorCsv(file.text).map((row) => ({
          ...row,
          date: row.date || defaults.date || new Date().toISOString().slice(0, 10),
        }));
        rows.push(...parsed);
        files.push({ name: file.originalName, rows: parsed.length });
        await store.updateImportFileStats(file.id, {
          rowsTotal: parsed.length,
          rowsOk: parsed.length,
          rowsError: 0,
          status: dryRun ? "dry_run" : "parsed",
        });
      }

      let result: { setId: string; saved: number; updated: number } | null = null;
      if (!dryRun && rows.length > 0) {
        result = await store.saveTopvisorPositions({
          projectId,
          region: defaults.region ?? "213",
          engine: defaults.engine ?? "yandex",
          device: defaults.device ?? "desktop",
          rows,
        });
      }
      await store.updateRunManifest(ctx.job.runId, {
        topvisorImport: {
          dryRun,
          files,
          rows: rows.length,
          preview: rows.slice(0, 20),
          ...(result ? { setId: result.setId, saved: result.saved, updated: result.updated } : {}),
        },
      });
      ctx.log.info("topvisor import finished", { rows: rows.length, dryRun, saved: result?.saved ?? 0 });
      return { completeness: rows.length > 0 ? 1 : 0 };
    },
  };
}
