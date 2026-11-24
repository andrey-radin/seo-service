import { describe, expect, it } from "vitest";
import { PassThrough } from "node:stream";
import { createAiBotLogsHandler, type AiBotLogsReport } from "./ai-bot-logs";
import { createMemoryStore, createTestContext } from "./test-support";

/**
 * Патч v3.8.1 §5: анализ логов на AI-ботов. Файл мокается готовым stream,
 * формат — nginx combined.
 */

function logLine(ip: string, day: string, url: string, status: number, ua: string): string {
  return `${ip} - - [${day}:10:15:00 +0300] "GET ${url} HTTP/1.1" ${status} 1234 "-" "${ua}"`;
}

function streamOf(lines: string[]): NodeJS.ReadableStream {
  const stream = new PassThrough();
  stream.end(lines.join("\n"));
  return stream;
}

describe("createAiBotLogsHandler", () => {
  it("фильтрует AI-ботов по User-Agent и агрегирует по дням/ботам/URL", async () => {
    const { store, state } = createMemoryStore();
    const handler = createAiBotLogsHandler(store, {
      readStream: streamOf([
        logLine("1.2.3.4", "20/Nov/2026", "/", 200, "Mozilla/5.0 (compatible; GPTBot/1.2)"),
        logLine("1.2.3.4", "20/Nov/2026", "/pricing", 200, "Mozilla/5.0 (compatible; GPTBot/1.2)"),
        logLine("5.6.7.8", "21/Nov/2026", "/", 200, "Mozilla/5.0 (compatible; PerplexityBot/1.0)"),
        logLine("5.6.7.8", "21/Nov/2026", "/blog", 404, "claude-bot"),
        // Не бот:
        logLine("9.9.9.9", "21/Nov/2026", "/", 200, "Mozilla/5.0 (Windows NT 10.0) Chrome"),
        // Мусорная строка:
        "not a log line",
      ]),
    });

    const { ctx, job } = createTestContext({ kind: "ai_bot_logs", payload: {} });
    const result = (await handler.handle(ctx)) as { completeness?: number };
    expect(result.completeness).toBe(1);

    const report = state.manifests.get(job.runId)?.aiBotLogs as AiBotLogsReport;
    expect(report.totalLines).toBe(6);
    expect(report.matchedLines).toBe(4);    expect(report.byDay).toEqual([
      { day: "2026-11-20", hits: 2 },
      { day: "2026-11-21", hits: 2 },
    ]);
    expect(report.byBot[0]).toMatchObject({ bot: "GPTBot", hits: 2, uniqueIps: 1 });
    expect(report.topPages[0]).toMatchObject({ url: "/", hits: 2 });
    expect(report.notes).toHaveLength(0);
  });

  it("нет ботов в логе — честная note и completeness 0", async () => {
    const { store, state } = createMemoryStore();
    const handler = createAiBotLogsHandler(store, {
      readStream: streamOf([logLine("9.9.9.9", "20/Nov/2026", "/", 200, "Googlebot/2.1")]),
    });
    const { ctx, job } = createTestContext({ kind: "ai_bot_logs", payload: {} });
    const result = (await handler.handle(ctx)) as { completeness?: number };
    expect(result.completeness).toBe(0);
    const report = state.manifests.get(job.runId)?.aiBotLogs as AiBotLogsReport;
    expect(report.matchedLines).toBe(0);
    expect(report.notes[0]).toContain("AI-ботов в логе не найдено");
  });

  it("без filePath и stream — validation", async () => {
    const { store } = createMemoryStore();
    const handler = createAiBotLogsHandler(store);
    const { ctx } = createTestContext({ kind: "ai_bot_logs", payload: {} });
    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: "validation" });
  });
});
