import type { LlmUsage } from "@seo/llm";

/** Отчёт шага `meta_tag_edit` → `manifest.metatags` + CSV-выгрузка (§16, формат F3). */

export interface MetaTagWordstatRow {
  phrase: string;
  shows: number;
  freqType: string;
}

export interface MetaTagWordstatState {
  requested: boolean;
  rows: MetaTagWordstatRow[];
  note: string | null;
}

export interface MetaTagRowReport {
  url: string;
  oldTitle: string | null;
  oldDescription: string | null;
  newTitle: string | null;
  newDescription: string | null;
  /** Изменились ли метатеги относительно входных; null — страница не проверялась. */
  changed: boolean | null;
  keysUsed: string[];
  notes: string[];
}

export interface MetaTagEditReport {
  status: "done" | "unavailable";
  model: string | null;
  promptVersion: string;
  /** Ответ взят из llm_cache — повторного вызова провайдера не было. */
  cached: boolean;
  usage: LlmUsage | null;
  costUsd: number | null;
  reason: string | null;
  generatedAt: string;
  brand: string;
  region: string;
  pageCount: number;
  wordstat: MetaTagWordstatState;
  rows: MetaTagRowReport[];
  notes: string[];
}

function csvCell(value: string | null): string {
  const text = value ?? "";
  return /[";\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** CSV-копия таблицы метатегов (utf-8-sig, разделитель `;`, как у донора). */
export function metaTagEditCsv(report: MetaTagEditReport): string {
  const header = "url;current_title;current_description;new_title;new_description;keys_used;notes";
  const lines = report.rows.map((row) =>
    [row.url, row.oldTitle, row.oldDescription, row.newTitle, row.newDescription,
      row.keysUsed.join(", "), row.notes.join("; ")].map(csvCell).join(";"),
  );
  return `\uFEFF${[header, ...lines].join("\r\n")}\r\n`;
}
