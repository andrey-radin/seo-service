import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  JobError,
  lemmatizePhrase,
  normalizeUrl,
  registrableDomain,
} from "@seo/shared";
import type { DomainStore } from "./store";
import type { JobContext, JobHandler, HandlerResult } from "./types";

/**
 * F-T1-03 «Работа со списками»: детерминированные set-операции над строками,
 * URL и фразами. Сети нет, поэтому результат воспроизводим и проверяется
 * юнит-тестами.
 *
 * Правила нормализации намеренно разные для трёх видов значений:
 *  - абсолютный http(s)-URL нормализуется (`normalizeUrl`): хост в нижнем
 *    регистре, tracking-параметры и fragment отбрасываются, **путь остаётся
 *    регистрозависимым** — `/Page` и `/page` это разные ресурсы;
 *  - при `psl=true` домен/URL сводится к registrable domain (PSL, без догадок:
 *    не распозналось — значение остаётся как есть, попадает в `invalid`);
 *  - обычная строка/фраза: trim, опционально нижний регистр и лемма-ключ.
 */

export const LIST_OPS_LIMIT = 100_000;
export const LIST_PREVIEW_LIMIT = 50;

export type ListOpsOperation =
  | "dedupe"
  | "intersect"
  | "difference"
  | "compare"
  | "normalize";

const OPERATIONS: ReadonlySet<string> = new Set<ListOpsOperation>([
  "dedupe",
  "intersect",
  "difference",
  "compare",
  "normalize",
]);

const NEEDS_RIGHT: ReadonlySet<ListOpsOperation> = new Set<ListOpsOperation>([
  "intersect",
  "difference",
  "compare",
]);

export interface ListOpsInput {
  operation: ListOpsOperation;
  left: readonly string[];
  right?: readonly string[];
  lemmatize?: boolean;
  caseSensitive?: boolean;
  psl?: boolean;
  trim?: boolean;
}

export interface ListOpsStats {
  left: number;
  right: number;
  result: number;
  /** Сколько строк отброшено как дубли внутри каждого списка. */
  duplicatesRemoved: number;
  /** Значения, которые `psl=true` не смог распознать как домен. */
  invalid: number;
  /** Только для `compare`. */
  common: number | null;
  added: number | null;
  removed: number | null;
}

export interface ListOpsReport {
  checkedAt: string;
  operation: ListOpsOperation;
  options: {
    lemmatize: boolean;
    caseSensitive: boolean;
    psl: boolean;
    trim: boolean;
  };
  stats: ListOpsStats;
  result: {
    count: number;
    preview: string[];
    previewLimit: number;
    truncated: boolean;
    /** Абсолютный путь к файлу с полным результатом; null — результат пуст. */
    path: string | null;
  };
  notes: string[];
  warnings: string[];
}

interface NormalizedEntry {
  /** Как строка выглядела во входе (после trim). */
  original: string;
  /** Нормализованное представление — его отдаёт `normalize`. */
  display: string;
  key: string;
  invalid: boolean;
  /** Значение распознано как абсолютный http(s)-URL (путь регистрозависим). */
  url: boolean;
}

function parseHttpUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}

export function normalizeEntry(raw: string, input: ListOpsInput): NormalizedEntry {
  const trim = input.trim !== false;
  const original = trim ? raw.trim() : raw;
  if (!original) return { original, display: "", key: "", invalid: false, url: false };

  const url = parseHttpUrl(original);
  if (url) {
    let normalized: string;
    try {
      normalized = normalizeUrl(url.toString());
    } catch {
      normalized = original;
    }
    if (input.psl === true) {
      const registrable = registrableDomain(url.hostname);
      if (registrable) {
        return { original, display: registrable, key: registrable, invalid: false, url: true };
      }
      return { original, display: normalized, key: normalized, invalid: true, url: true };
    }
    return { original, display: normalized, key: normalized, invalid: false, url: true };
  }

  let display = original;
  let invalid = false;
  if (input.psl === true) {
    const registrable = registrableDomain(display);
    if (registrable) display = registrable;
    else invalid = true;
  }

  let key = input.caseSensitive === true ? display : display.toLowerCase();
  if (input.lemmatize === true && input.psl !== true) {
    const mask = lemmatizePhrase(display, { dropStopwords: false }).mask;
    if (mask) key = mask;
  }
  return { original, display, key, invalid, url: false };
}

/** Строка в файл: значения с переводами строк разрезали бы результат на строки. */
function oneLine(value: string): string {
  return value.replace(/[\r\n]+/g, " ");
}

function uniqueByKey(entries: readonly NormalizedEntry[]): {
  unique: NormalizedEntry[];
  duplicates: number;
} {
  const seen = new Set<string>();
  const unique: NormalizedEntry[] = [];
  let duplicates = 0;
  for (const entry of entries) {
    if (seen.has(entry.key)) {
      duplicates += 1;
      continue;
    }
    seen.add(entry.key);
    unique.push(entry);
  }
  return { unique, duplicates };
}

function assertList(name: string, values: readonly string[]): void {
  if (values.length > LIST_OPS_LIMIT) {
    throw new JobError(
      "validation",
      `list_ops: ${name} содержит ${values.length} строк — лимит ${LIST_OPS_LIMIT}`,
    );
  }
}

export function computeListOps(input: ListOpsInput): { report: ListOpsReport; lines: string[] } {
  if (!OPERATIONS.has(input.operation)) {
    throw new JobError("validation", `list_ops: неизвестная операция ${String(input.operation)}`);
  }
  if (input.left.length === 0) {
    throw new JobError("validation", "list_ops: нужен непустой left");
  }
  if (NEEDS_RIGHT.has(input.operation) && input.right === undefined) {
    throw new JobError(
      "validation",
      `list_ops: операция ${input.operation} требует right`,
    );
  }
  assertList("left", input.left);
  assertList("right", input.right ?? []);

  const options = {
    lemmatize: input.lemmatize === true,
    caseSensitive: input.caseSensitive === true,
    psl: input.psl === true,
    trim: input.trim !== false,
  };

  const leftAll = input.left.map((value) => normalizeEntry(value, input));
  const rightAll = (input.right ?? []).map((value) => normalizeEntry(value, input));
  // Пустая строка после trim (или строка без единой леммы) не значение списка:
  // сравнивать её не с чем, поэтому она отбрасывается, а не попадает в результат.
  const empty = [...leftAll, ...rightAll].filter((entry) => entry.key === "").length;
  const leftEntries = leftAll.filter((entry) => entry.key !== "");
  const rightEntries = rightAll.filter((entry) => entry.key !== "");
  const left = uniqueByKey(leftEntries);
  const right = uniqueByKey(rightEntries);

  const invalid = [...leftEntries, ...rightEntries].filter((entry) => entry.invalid).length;
  const rightKeys = new Set(rightEntries.map((entry) => entry.key));
  const leftKeys = new Set(leftEntries.map((entry) => entry.key));

  let lines: string[];
  let stats: ListOpsStats;

  switch (input.operation) {
    case "dedupe": {
      lines = left.unique.map((entry) => oneLine(entry.original));
      stats = {
        left: leftEntries.length,
        right: rightEntries.length,
        result: lines.length,
        duplicatesRemoved: left.duplicates + right.duplicates,
        invalid,
        common: null,
        added: null,
        removed: null,
      };
      break;
    }
    case "normalize": {
      lines = left.unique.map((entry) =>
        oneLine(entry.url || options.caseSensitive ? entry.display : entry.display.toLowerCase()),
      );
      stats = {
        left: leftEntries.length,
        right: rightEntries.length,
        result: lines.length,
        duplicatesRemoved: left.duplicates + right.duplicates,
        invalid,
        common: null,
        added: null,
        removed: null,
      };
      break;
    }
    case "intersect": {
      const kept = left.unique.filter((entry) => rightKeys.has(entry.key));
      lines = kept.map((entry) => oneLine(entry.original));
      stats = {
        left: leftEntries.length,
        right: rightEntries.length,
        result: lines.length,
        duplicatesRemoved: left.duplicates + right.duplicates,
        invalid,
        common: null,
        added: null,
        removed: null,
      };
      break;
    }
    case "difference": {
      const kept = left.unique.filter((entry) => !rightKeys.has(entry.key));
      lines = kept.map((entry) => oneLine(entry.original));
      stats = {
        left: leftEntries.length,
        right: rightEntries.length,
        result: lines.length,
        duplicatesRemoved: left.duplicates + right.duplicates,
        invalid,
        common: null,
        added: null,
        removed: null,
      };
      break;
    }
    default: {
      const common = left.unique.filter((entry) => rightKeys.has(entry.key));
      const removed = left.unique.filter((entry) => !rightKeys.has(entry.key));
      const added = right.unique.filter((entry) => !leftKeys.has(entry.key));
      lines = [
        ...added.map((entry) => `+\t${oneLine(entry.original)}`),
        ...removed.map((entry) => `-\t${oneLine(entry.original)}`),
        ...common.map((entry) => `=\t${oneLine(entry.original)}`),
      ];
      stats = {
        left: leftEntries.length,
        right: rightEntries.length,
        result: lines.length,
        duplicatesRemoved: left.duplicates + right.duplicates,
        invalid,
        common: common.length,
        added: added.length,
        removed: removed.length,
      };
      break;
    }
  }

  const notes: string[] = [];
  if (input.operation === "compare") {
    notes.push(
      "в файле и preview префикс '+': появилось справа, '-': пропало, '=': есть в обоих",
    );
  }
  if (input.operation === "normalize") {
    notes.push("normalize отдаёт нормализованное представление (dedupe — исходное написание)");
  }
  if (options.psl) {
    notes.push(
      "psl=true: значения сводятся к registrable domain; лемматизация для доменов не применяется",
    );
  }
  notes.push(
    "абсолютные http(s)-URL нормализуются (хост в нижнем регистре, tracking-параметры и fragment " +
      "отбрасываются), путь остаётся регистрозависимым",
  );
  if (options.lemmatize && !options.psl) {
    notes.push(
      "лемматизация — русский baseline (§17.11) и влияет только на ключ сравнения, " +
        "а не на выдачу; для фраз вне словаря ключ равен строке",
    );
  }
  if (empty > 0) {
    notes.push(`${empty} пустых значений пропущено (сравнивать нечего)`);
  }

  const warnings: string[] = [];
  if (invalid > 0) {
    warnings.push(
      `${invalid} значений не распознаны как домены (psl) — сравнены как строки`,
    );
  }

  const preview = lines.slice(0, LIST_PREVIEW_LIMIT);
  const report: ListOpsReport = {
    checkedAt: new Date().toISOString(),
    operation: input.operation,
    options,
    stats,
    result: {
      count: lines.length,
      preview,
      previewLimit: LIST_PREVIEW_LIMIT,
      truncated: lines.length > preview.length,
      path: null,
    },
    notes,
    warnings,
  };

  return { report, lines };
}

/** Полный результат в файл: 100k строк в `runs.manifest` раздули бы jsonb. */
export function writeListOpsResult(
  reportsDir: string,
  runId: string,
  operation: ListOpsOperation,
  lines: readonly string[],
): string {
  if (!/^[A-Za-z0-9-]{1,64}$/.test(runId)) {
    throw new JobError("validation", "list_ops: недопустимый runId для пути файла");
  }
  const dir = resolve(reportsDir, runId);
  mkdirSync(dir, { recursive: true });
  const target = resolve(dir, `list-ops-${operation}.txt`);
  const tmp = `${target}.${process.pid}.tmp`;
  writeFileSync(tmp, `${lines.join("\n")}\n`, "utf8");
  renameSync(tmp, target);
  return target;
}

function payloadStrings(payload: Record<string, unknown>, key: string): string[] | undefined {
  const value = payload[key];
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

export function createListOpsHandler(store: DomainStore): JobHandler {
  return {
    id: "list_ops",
    kinds: ["list_ops"],

    async handle(ctx: JobContext): Promise<HandlerResult> {
      const { payload } = ctx.job;
      const right = payloadStrings(payload, "right");
      const input: ListOpsInput = {
        operation: payload.operation as ListOpsOperation,
        left: payloadStrings(payload, "left") ?? [],
        ...(right === undefined ? {} : { right }),
        lemmatize: payload.lemmatize === true,
        caseSensitive: payload.caseSensitive === true,
        psl: payload.psl === true,
        trim: payload.trim !== false,
      };

      const { report, lines } = computeListOps(input);
      if (lines.length > 0) {
        report.result.path = writeListOpsResult(
          ctx.env.REPORTS_DIR,
          ctx.job.runId,
          report.operation,
          lines,
        );
      } else {
        report.notes.push("результат пуст — файл не создавался");
      }

      await store.updateRunManifest(ctx.job.runId, { listOps: report });

      ctx.log.info("list ops finished", {
        operation: report.operation,
        left: report.stats.left,
        right: report.stats.right,
        result: report.result.count,
        duplicatesRemoved: report.stats.duplicatesRemoved,
      });

      return { completeness: 1 };
    },
  };
}
