import { createReadStream } from "node:fs";
import { resolve } from "node:path";
import { createGunzip, type Gunzip } from "node:zlib";
import readline from "node:readline";
import { z } from "zod";
import { JobError, safePath, uuidSchema } from "@seo/shared";
import type { DomainStore } from "./store";
import type { JobContext, JobHandler, HandlerResult } from "./types";

/**
 * Патч v3.8.1 §5 (F-T2-22-новый): анализ логов веб-сервера на активность AI-ботов.
 *
 * Killer feature: мы видим не то, что ИИ *говорит* о сайте, а то, что ИИ *делает*
 * на сайте. Stream-парсинг файла (строка за строкой, без полной загрузки в RAM),
 * фильтрация по User-Agent из `dictionaries.ai_bots`, агрегация по дням и URL.
 * Локальная обработка — 0 кредитов, без внешних API (§28).
 */

/** Подстроки User-Agent, считающиеся AI-ботами (патч v3.8.1 §7.2). */
export const AI_BOT_UA_PATTERNS: readonly string[] = [
  "GPTBot",
  "OAI-SearchBot",
  "ChatGPT-User",
  "ClaudeBot",
  "Claude-Web",
  "claude-bot",
  "anthropic-ai",
  "PerplexityBot",
  "Google-Extended",
  "Applebot-Extended",
  "Amazonbot",
  "Bytespider",
  "CCBot",
  "Omgilibot",
  "FacebookBot",
  "Meta-ExternalAgent",
  "YandexGPT",
  "YandexAdditional",
  "Yandex-Neuro",
  "GigaChat",
  "SberBot",
  "Perplexity", // перцептивный краулер бывает без суффикса Bot
];

/** Форматы логов: nginx combined, Apache, Bitrix (_combined). */
const LOG_LINE_RE =
  /^(?<ip>\S+)\s+\S+\s+\S+\s+\[[^\]]+\]\s+"(?<method>\S+)\s+(?<url>\S+)[^"]*"\s+(?<status>\d{3})\s+(?<bytes>\S+)(?:\s+"[^"]*"\s+"(?<ua>[^"]*)")?/;

export interface AiBotLogEntry {
  /** Идентификатор бота (подстрока UA). */
  bot: string;
  url: string;
  status: number;
  day: string;
}

export interface AiBotLogDayRow {
  day: string;
  hits: number;
}

export interface AiBotLogBotRow {
  bot: string;
  hits: number;
  uniqueIps: Set<string> extends never ? never : number;
}

export interface AiBotLogPageRow {
  url: string;
  hits: number;
}

export interface AiBotLogsReport {
  checkedAt: string;
  /** Пользовательское имя; серверный путь в отчёт не попадает. */
  file: string;
  importFileId: string;
  totalLines: number;
  matchedLines: number;
  /** Хиты по дням (для графика). */
  byDay: AiBotLogDayRow[];
  /** По ботам. */
  byBot: Array<{ bot: string; hits: number; uniqueIps: number }>;
  /** Топ-10 страниц, которые интересуют ИИ. */
  topPages: AiBotLogPageRow[];
  notes: string[];
}

export interface AiBotLogsHandlerOptions {
  /** Максимальный размер файла, байт (защита от случайного гигантского файла). */
  maxFileBytes?: number;
  /** Кол-во дней в графике (агрегация по дням). */
  maxDays?: number;
  /** Готовый текстовый stream (для тестов; ownership/import record проверяется). */
  readStream?: NodeJS.ReadableStream;
}

const aiBotLogsPayloadSchema = z.object({
  projectId: uuidSchema,
  importFileId: uuidSchema,
}).strict();

interface AggregateState {
  totalLines: number;
  matched: number;
  hitsByDay: Map<string, number>;
  hitsByBot: Map<string, { hits: number; ips: Set<string> }>;
  hitsByUrl: Map<string, number>;
}

const DEFAULT_MAX_FILE_BYTES = 512 * 1024 * 1024; // 512 MB
const DEFAULT_MAX_DAYS = 60;

function detectBot(ua: string): string | null {
  const lower = ua.toLowerCase();
  for (const pattern of AI_BOT_UA_PATTERNS) {
    if (lower.includes(pattern.toLowerCase())) return pattern;
  }
  return null;
}

function parseLine(line: string): { ip: string; url: string; status: number; ua: string } | null {
  const match = LOG_LINE_RE.exec(line);
  if (match?.groups === undefined) return null;
  return {
    ip: match.groups.ip ?? "",
    url: match.groups.url ?? "",
    status: Number(match.groups.status ?? 0),
    ua: match.groups.ua ?? "",
  };
}

/** Nginx `%v:%p` и URL с query: нормализуем к path для сопоставления с llms.txt. */
function normalizeUrl(raw: string): string {
  try {
    const url = new URL(raw, "https://log.local");
    return url.pathname;
  } catch {
    return raw.split("?")[0] ?? raw;
  }
}

async function processStream(
  stream: NodeJS.ReadableStream,
  state: AggregateState,
  maxLines = 5_000_000,
): Promise<void> {
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  for await (const line of rl) {
    state.totalLines += 1;
    if (state.totalLines > maxLines) break;
    const parsed = parseLine(line);
    if (parsed === null) continue;
    const bot = detectBot(parsed.ua);
    if (bot === null) continue;
    state.matched += 1;
    const url = normalizeUrl(parsed.url);
    // День из лога: [27/Nov/2026:10:15:00 +0300]
    const dayMatch = /\[(?<day>\d{2})\/(?<mon>\w{3})\/(?<year>\d{4})/.exec(line);
    const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const monthIdx = dayMatch ? MONTHS.indexOf(dayMatch.groups?.mon ?? "") : -1;
    const day =
      monthIdx >= 0 && dayMatch
        ? `${dayMatch.groups?.year}-${String(monthIdx + 1).padStart(2, "0")}-${dayMatch.groups?.day}`
        : "unknown";
    state.hitsByDay.set(day, (state.hitsByDay.get(day) ?? 0) + 1);

    const botRow = state.hitsByBot.get(bot) ?? { hits: 0, ips: new Set<string>() };
    botRow.hits += 1;
    if (parsed.ip) botRow.ips.add(parsed.ip);
    state.hitsByBot.set(bot, botRow);

    state.hitsByUrl.set(url, (state.hitsByUrl.get(url) ?? 0) + 1);
  }
}

function top<T>(map: Map<string, T>, limit: number, hits: (row: T) => number): Array<{ url: string; hits: number }> {
  return [...map.entries()]
    .map(([url, row]) => ({ url, hits: hits(row) }))
    .sort((a, b) => b.hits - a.hits)
    .slice(0, limit);
}

export function createAiBotLogsHandler(
  store: DomainStore,
  options: AiBotLogsHandlerOptions = {},
): JobHandler {
  return {
    id: "ai_bot_logs",
    kinds: ["ai_bot_logs"],

    async handle(ctx: JobContext): Promise<HandlerResult> {
      const { job, log } = ctx;
      if (job.lane === "browser") {
        throw new JobError(
          "engine_unavailable",
          "ai_bot_logs: локальный парсинг файла, запустите в service-lane",
        );
      }

      const parsed = aiBotLogsPayloadSchema.safeParse(job.payload);
      if (!parsed.success) {
        throw new JobError(
          "validation",
          `ai_bot_logs: ${parsed.error.issues.map((issue) => issue.message).join("; ")}`,
        );
      }
      const { projectId, importFileId } = parsed.data;
      const file = await store.getImportFile(importFileId);
      if (!file || file.path === null || file.projectId !== projectId) {
        throw new JobError("validation", "ai_bot_logs: файл не найден или принадлежит другому проекту");
      }
      if (file.kind !== "generic" || !/\.(log|gz)$/i.test(file.originalName)) {
        throw new JobError("validation", "ai_bot_logs: нужен загруженный generic-файл .log или .gz");
      }
      const canonicalPath = safePath(resolve(ctx.env.UPLOAD_DIR, "imports"), file.path);
      if (canonicalPath === null) {
        throw new JobError("validation", "ai_bot_logs: путь импорта вне uploads/imports или является symlink");
      }

      const maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
      const maxDays = options.maxDays ?? DEFAULT_MAX_DAYS;
      const state: AggregateState = {
        totalLines: 0,
        matched: 0,
        hitsByDay: new Map(),
        hitsByBot: new Map(),
        hitsByUrl: new Map(),
      };

      let source: NodeJS.ReadableStream | null = options.readStream ?? null;
      let gzStream: Gunzip | null = null;
      try {
        const { stat } = await import("node:fs/promises");
        const info = await stat(canonicalPath).catch(() => null);
        if (info === null) {
          throw new JobError("validation", `ai_bot_logs: файл ${importFileId} не найден`);
        }
        if (!info.isFile()) {
          throw new JobError("validation", "ai_bot_logs: импорт не является обычным файлом");
        }
        if (info.size > maxFileBytes) {
          throw new JobError(
            "validation",
            `ai_bot_logs: файл ${file.originalName} больше лимита ${Math.round(maxFileBytes / 1024 / 1024)} МБ`,
          );
        }
        if (source === null) {
          const fileStream = createReadStream(canonicalPath, { encoding: "utf8" });
          if (/\.gz$/i.test(file.originalName)) {
            gzStream = createGunzip();
            source = fileStream.pipe(gzStream);
          } else {
            source = fileStream;
          }
        }
        await processStream(source as NodeJS.ReadableStream, state);
      } finally {
        gzStream?.close();
      }

      const byDay = [...state.hitsByDay.entries()]
        .map(([day, hits]) => ({ day, hits }))
        .sort((a, b) => a.day.localeCompare(b.day))
        .slice(-maxDays);

      const report: AiBotLogsReport = {
        checkedAt: new Date().toISOString(),
        file: file.originalName,
        importFileId,
        totalLines: state.totalLines,
        matchedLines: state.matched,
        byDay,
        byBot: [...state.hitsByBot.entries()]
          .map(([bot, row]) => ({ bot, hits: row.hits, uniqueIps: row.ips.size }))
          .sort((a, b) => b.hits - a.hits),
        topPages: top(state.hitsByUrl, 10, (row) => row),
        notes: [],
      };

      if (state.matched === 0) {
        report.notes.push(
          "AI-ботов в логе не найдено: либо боты не приходят (проблема индексации/robots), либо формат лога не combined/nginx",
        );
      }

      await store.updateRunManifest(job.runId, { aiBotLogs: report });
      log.info("ai_bot_logs finished", {
        file: report.file,
        totalLines: state.totalLines,
        matched: state.matched,
      });
      return { completeness: state.totalLines > 0 && state.matched > 0 ? 1 : 0 };
    },
  };
}
