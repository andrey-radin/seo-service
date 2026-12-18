import { and, count, eq, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { chunkArray } from "@seo/shared";
import type { Database } from "../client";
import { evidenceObjects, reportEvidenceRefs } from "../schema/index";

/**
 * Evidence (§7.2): CAS по sha256, дедуп и refcount.
 *
 * Файлы пишет worker (content-addressed storage на диске), БД хранит только
 * метаданные и счётчик ссылок. Строка без ссылок не удаляется сразу: её добирает
 * `evidence_gc` по expires_at, поэтому повторный краул того же контента не
 * пересоздаёт файл.
 */

const CHUNK = 500;

export interface EvidenceObjectRecord {
  sha256: string;
  kind: string;
  size: number;
  path: string;
  redacted?: boolean;
  expiresAt?: Date | null;
}

export interface RecordedEvidence {
  sha256: string;
  refcount: number;
  /** Строка уже была в БД: файл на диске переиспользован, а не перезаписан. */
  reused: boolean;
}

/** Идемпотентная регистрация: тот же sha повышает refcount, а не дублирует строку. */
export async function recordEvidenceObject(
  db: Database,
  record: EvidenceObjectRecord,
): Promise<RecordedEvidence> {
  const rows = await db
    .insert(evidenceObjects)
    .values({
      sha256: record.sha256,
      kind: record.kind,
      size: record.size,
      path: record.path,
      redacted: record.redacted ?? true,
      refcount: 1,
      expiresAt: record.expiresAt ?? null,
    })
    .onConflictDoUpdate({
      target: evidenceObjects.sha256,
      // expires_at не сокращаем: продление жизни уже сохранённого объекта
      // не должно зависеть от порядка ссылок.
      set: { refcount: sql`${evidenceObjects.refcount} + 1` },
    })
    .returning({ sha256: evidenceObjects.sha256, refcount: evidenceObjects.refcount });

  const row = rows[0];
  if (!row) throw new Error(`evidence_objects: запись ${record.sha256} не вернула строку`);
  return { sha256: row.sha256, refcount: row.refcount, reused: row.refcount > 1 };
}

/** Снятие ссылок (перекраул run-а): refcount не уходит в минус. */
export async function releaseEvidenceObjects(
  db: Database,
  shas: readonly string[],
): Promise<number> {
  const unique = [...new Set(shas.filter((sha) => sha.length > 0))];
  if (unique.length === 0) return 0;
  let released = 0;
  for (const chunk of chunkArray(unique, CHUNK)) {
    const rows = await db
      .update(evidenceObjects)
      .set({ refcount: sql`greatest(${evidenceObjects.refcount} - 1, 0)` })
      .where(inArray(evidenceObjects.sha256, chunk))
      .returning({ sha256: evidenceObjects.sha256 });
    released += rows.length;
  }
  return released;
}

export interface ReportEvidenceRefRecord {
  sha256: string;
  /** Секция отчёта: ^[a-z][a-z0-9_]{0,63}$ (CHECK в БД). */
  section: string;
}

/**
 * Привязка evidence к отчёту. reports.evidence_complete пересчитывают триггеры
 * §5.8 — здесь флаг руками не выставляется.
 */
export async function insertReportEvidenceRefs(
  db: Database,
  reportId: string,
  refs: readonly ReportEvidenceRefRecord[],
): Promise<number> {
  const unique = new Map<string, ReportEvidenceRefRecord>();
  for (const ref of refs) {
    if (!ref.sha256) continue;
    unique.set(`${ref.section}\u0000${ref.sha256}`, ref);
  }
  if (unique.size === 0) return 0;

  let inserted = 0;
  for (const chunk of chunkArray([...unique.values()], CHUNK)) {
    const rows = await db
      .insert(reportEvidenceRefs)
      .values(
        chunk.map((ref) => ({
          reportId,
          evidenceSha256: ref.sha256,
          section: ref.section,
        })),
      )
      .onConflictDoNothing()
      .returning({ evidenceSha256: reportEvidenceRefs.evidenceSha256 });
    inserted += rows.length;
  }
  return inserted;
}

export interface EvidenceRow {
  sha256: string;
  kind: string;
  size: number;
  path: string;
  refcount: number;
  expiresAt: Date | null;
}

/** Кандидаты на GC (§7.6): истёк срок и никто на объект не ссылается. */
export async function listExpiredEvidence(
  db: Database,
  now: Date = new Date(),
  limit = 500,
): Promise<EvidenceRow[]> {
  const rows = await db
    .select({
      sha256: evidenceObjects.sha256,
      kind: evidenceObjects.kind,
      size: evidenceObjects.size,
      path: evidenceObjects.path,
      refcount: evidenceObjects.refcount,
      expiresAt: evidenceObjects.expiresAt,
    })
    .from(evidenceObjects)
    .where(
      and(
        lte(evidenceObjects.expiresAt, now),
        or(eq(evidenceObjects.refcount, 0), isNull(evidenceObjects.refcount)),
      ),
    )
    .limit(limit);
  return rows;
}

/** Суммарный объём evidence (алерт по диску, §7.6). */
export async function sumEvidenceBytes(
  db: Database,
): Promise<{ objects: number; bytes: number }> {
  const rows = await db
    .select({ objects: count(), bytes: sql<string>`coalesce(sum(${evidenceObjects.size}), 0)` })
    .from(evidenceObjects);
  const row = rows[0];
  return { objects: Number(row?.objects ?? 0), bytes: Number(row?.bytes ?? 0) };
}

/**
 * Удаление строки evidence. Файл удаляет вызывающий (сначала диск, потом строка):
 * если упасть между шагами, останется строка без файла — это лечится повтором GC,
 * а обратный порядок оставил бы файл без метаданных навсегда.
 */
export async function deleteEvidenceObjects(
  db: Database,
  shas: readonly string[],
): Promise<number> {
  const unique = [...new Set(shas.filter((sha) => sha.length > 0))];
  if (unique.length === 0) return 0;
  let deleted = 0;
  for (const chunk of chunkArray(unique, CHUNK)) {
    const rows = await db
      .delete(evidenceObjects)
      .where(inArray(evidenceObjects.sha256, chunk))
      .returning({ sha256: evidenceObjects.sha256 });
    deleted += rows.length;
  }
  return deleted;
}
