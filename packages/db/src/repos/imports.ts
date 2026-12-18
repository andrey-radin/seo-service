import { eq } from "drizzle-orm";
import type { Database } from "../client";
import { importFiles } from "../schema/index";

/**
 * F-T1-01/02: загруженные файлы импорта. Путь к файлу хранится в `evidence_ref`
 * (поле уже есть в схеме §5.4), статистика строк обновляется после разбора.
 */

export type ImportKind = "topvisor" | "keywords" | "urls" | "generic";

export interface ImportFileRow {
  id: string;
  projectId: string;
  kind: ImportKind;
  originalName: string;
  path: string | null;
  rowsTotal: number;
  rowsOk: number;
  rowsError: number;
  status: string;
}

export async function createImportFile(
  db: Database,
  input: {
    projectId: string;
    kind: ImportKind;
    originalName: string;
    path: string;
    createdBy: string;
  },
): Promise<string> {
  const [row] = await db
    .insert(importFiles)
    .values({
      projectId: input.projectId,
      kind: input.kind,
      originalName: input.originalName,
      evidenceRef: input.path,
      createdBy: input.createdBy,
    })
    .returning({ id: importFiles.id });
  if (!row) throw new Error("import file insert returned no row");
  return row.id;
}

export async function getImportFile(db: Database, id: string): Promise<ImportFileRow | null> {
  const [row] = await db.select().from(importFiles).where(eq(importFiles.id, id)).limit(1);
  if (!row) return null;
  return {
    id: row.id,
    projectId: row.projectId,
    kind: row.kind as ImportKind,
    originalName: row.originalName,
    path: row.evidenceRef,
    rowsTotal: row.rowsTotal,
    rowsOk: row.rowsOk,
    rowsError: row.rowsError,
    status: row.status,
  };
}

export async function updateImportFileStats(
  db: Database,
  id: string,
  stats: { rowsTotal: number; rowsOk: number; rowsError: number; status: string },
): Promise<void> {
  await db
    .update(importFiles)
    .set({
      rowsTotal: stats.rowsTotal,
      rowsOk: stats.rowsOk,
      rowsError: stats.rowsError,
      status: stats.status,
    })
    .where(eq(importFiles.id, id));
}
