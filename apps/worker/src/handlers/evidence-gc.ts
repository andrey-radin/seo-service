import { existsSync, rmSync } from "node:fs";
import { createEvidenceCas, type EvidenceCas } from "../evidence/cas";
import type { DomainStore } from "./store";
import type { JobContext, JobHandler, HandlerResult } from "./types";

/**
 * evidence_gc (§7.6): удаление evidence по retention.
 *
 * Порядок «сначала файл, потом строка» осознанный: если процесс упадёт между
 * шагами, останется строка без файла — повторный GC её доберёт (файла нет —
 * считаем `filesMissing` и удаляем строку). Обратный порядок оставлял бы файл,
 * на который уже никто не ссылается, навсегда.
 *
 * Триггер §5.8 сам помечает `report_evidence_refs.evidence_available=false`,
 * когда строка удаляется, поэтому отчёты честно показывают «данные удалены
 * по политике хранения», а `evidence_complete` пересчитывается.
 */

export const DEFAULT_EVIDENCE_MAX_BYTES = 20 * 1024 * 1024 * 1024;
export const DEFAULT_EVIDENCE_GC_LIMIT = 500;

export interface EvidenceGcUsage {
  objects: number;
  bytes: number;
  maxBytes: number;
  overLimit: boolean;
}

export interface EvidenceGcReport {
  checkedAt: string;
  dryRun: boolean;
  /** Сколько строк-кандидатов вернула БД. */
  scanned: number;
  /** Сколько строк удалено (при dryRun — 0). */
  deleted: number;
  /** Сколько файлов удалено (при dryRun — сколько было бы удалено). */
  filesRemoved: number;
  filesMissing: number;
  bytesFreed: number;
  usage: EvidenceGcUsage;
  notes: string[];
  warnings: string[];
}

export interface EvidenceGcOptions {
  /** Инъекция CAS (тесты): по умолчанию `EVIDENCE_DIR`. */
  cas?: EvidenceCas;
  now?: () => Date;
  maxBytes?: number;
}

export interface EvidenceGcInput {
  dryRun?: boolean;
  limit?: number;
  maxBytes?: number;
}

function payloadFlag(payload: Record<string, unknown>, key: string): boolean {
  return payload[key] === true || payload[key] === "true";
}

function payloadNumber(payload: Record<string, unknown>, key: string): number | undefined {
  const raw = payload[key];
  const value = typeof raw === "number" ? raw : Number(raw);
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

export async function runEvidenceGc(
  store: DomainStore,
  cas: EvidenceCas,
  input: EvidenceGcInput,
  options: { now?: () => Date; maxBytes?: number } = {},
): Promise<EvidenceGcReport> {
  const now = (options.now ?? (() => new Date()))();
  const dryRun = input.dryRun === true;
  const limit = input.limit ?? DEFAULT_EVIDENCE_GC_LIMIT;
  const maxBytes = input.maxBytes ?? options.maxBytes ?? DEFAULT_EVIDENCE_MAX_BYTES;

  const candidates = await store.listExpiredEvidence(now, limit);
  const notes: string[] = [];
  const warnings: string[] = [];

  let filesRemoved = 0;
  let filesMissing = 0;
  let bytesFreed = 0;
  const removable: string[] = [];

  for (const row of candidates) {
    let target: string;
    try {
      target = cas.locate(row.path);
    } catch (error) {
      // Путь из БД вне корня CAS — не удаляем наугад, но и молчать нельзя.
      warnings.push(
        `evidence ${row.sha256}: путь «${row.path}» отклонён (${error instanceof Error ? error.message : String(error)})`,
      );
      continue;
    }

    const exists = existsSync(target);
    if (!exists) {
      filesMissing += 1;
    } else if (!dryRun) {
      rmSync(target, { force: true });
      filesRemoved += 1;
      bytesFreed += row.size;
    } else {
      // dryRun: считаем так, как было бы при реальном прогоне.
      filesRemoved += 1;
      bytesFreed += row.size;
    }
    removable.push(row.sha256);
  }

  const deleted = dryRun || removable.length === 0 ? 0 : await store.deleteEvidence(removable);

  const usageRaw = await store.getEvidenceUsage();
  const usage: EvidenceGcUsage = {
    objects: usageRaw.objects,
    bytes: usageRaw.bytes,
    maxBytes,
    overLimit: usageRaw.bytes > maxBytes,
  };

  if (dryRun) notes.push("dryRun: файлы и строки не удалялись");
  if (filesMissing > 0) {
    notes.push(
      `${filesMissing} строк без файла на диске: строка удаляется, восстанавливать нечего`,
    );
  }
  if (usage.overLimit) {
    warnings.push(
      `evidence занимает ${usage.bytes} байт — больше лимита ${maxBytes}: проверьте retention и диск`,
    );
  }
  if (candidates.length === limit) {
    notes.push(`достигнут лимит ${limit} объектов за прогон: запустите GC повторно`);
  }
  if (candidates.length === 0) notes.push("истёкших объектов с refcount=0 нет");

  return {
    checkedAt: now.toISOString(),
    dryRun,
    scanned: candidates.length,
    deleted,
    filesRemoved,
    filesMissing,
    bytesFreed,
    usage,
    notes,
    warnings,
  };
}

export function createEvidenceGcHandler(
  store: DomainStore,
  options: EvidenceGcOptions = {},
): JobHandler {
  return {
    id: "evidence_gc",
    kinds: ["evidence_gc"],

    async handle(ctx: JobContext): Promise<HandlerResult> {
      const cas = options.cas ?? createEvidenceCas(ctx.env.EVIDENCE_DIR);
      const limit = payloadNumber(ctx.job.payload, "limit");
      const maxBytes = payloadNumber(ctx.job.payload, "maxBytes");
      const report = await runEvidenceGc(
        store,
        cas,
        {
          dryRun: payloadFlag(ctx.job.payload, "dryRun"),
          ...(limit === undefined ? {} : { limit }),
          ...(maxBytes === undefined ? {} : { maxBytes }),
        },
        {
          ...(options.now === undefined ? {} : { now: options.now }),
          ...(options.maxBytes === undefined ? {} : { maxBytes: options.maxBytes }),
        },
      );

      await store.updateRunManifest(ctx.job.runId, { evidenceGc: report });

      if (report.warnings.length > 0) {
        ctx.log.warn("evidence gc warnings", { warnings: report.warnings });
      }
      ctx.log.info("evidence gc finished", {
        scanned: report.scanned,
        deleted: report.deleted,
        filesRemoved: report.filesRemoved,
        bytesFreed: report.bytesFreed,
        objects: report.usage.objects,
        bytes: report.usage.bytes,
        dryRun: report.dryRun,
      });

      return { completeness: 1 };
    },
  };
}
