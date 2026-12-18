import type { LlmUsage } from "@seo/llm";

/** Отчёт шага `topics_generate` → `manifest.topics` + CSV-выгрузка (§16, формат F3). */

export interface TopicsWordstatRow {
  phrase: string;
  shows: number;
  freqType: string;
}

export interface TopicsWordstatState {
  requested: boolean;
  rows: TopicsWordstatRow[];
  note: string | null;
}

export interface TopicKeywordReport {
  /** Запрос из семантического ядра. */
  phrase: string;
  /** Частотность из кэша Wordstat по точному (регистронезависимому) совпадению; null — данных нет (§28.8). */
  shows: number | null;
}

export interface TopicRowReport {
  title: string;
  intent: string;
  h2: string[];
  /** Ключи темы из семядра с честной частотой из кэша. */
  keywords: TopicKeywordReport[];
  whyUnique: string;
  notes: string[];
}

export interface TopicsReport {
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
  topic: string;
  region: string;
  count: number;
  semanticCore: string[];
  wordstat: TopicsWordstatState;
  topics: TopicRowReport[];
  notes: string[];
}

function csvCell(value: string): string {
  const text = value ?? "";
  return /[";\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/**
 * CSV-копия таблицы тем (utf-8-sig, разделитель `;`). Колонки донора «Название
 * статьи; Структура; Запросы из сем ядра»; частотность подставляется только там,
 * где она реально есть в кэше, без выдуманных чисел (§28.8).
 */
export function topicsCsv(report: TopicsReport): string {
  const header = "Название статьи;Структура;Запросы из сем ядра";
  const lines = report.topics.map((topic) => {
    const structure = topic.h2.join("\n");
    const queries = topic.keywords
      .map((keyword) => (keyword.shows === null ? keyword.phrase : `${keyword.phrase} ${keyword.shows}`))
      .join("\n");
    return [topic.title, structure, queries].map(csvCell).join(";");
  });
  return `\uFEFF${[header, ...lines].join("\r\n")}\r\n`;
}
