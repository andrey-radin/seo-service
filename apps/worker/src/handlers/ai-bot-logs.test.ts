import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAiBotLogsHandler, type AiBotLogsReport } from "./ai-bot-logs";
import { createMemoryStore, createTestContext } from "./test-support";

/** Анализ логов AI-ботов: только tenant-owned importFileId, без server path. */

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_PROJECT_ID = "22222222-2222-4222-8222-222222222222";

function logLine(ip: string, day: string, url: string, status: number, ua: string): string {
  return `${ip} - - [${day}:10:15:00 +0300] "GET ${url} HTTP/1.1" ${status} 1234 "-" "${ua}"`;
}

const BOT_LINES = [
  logLine("1.2.3.4", "20/Nov/2026", "/", 200, "Mozilla/5.0 (compatible; GPTBot/1.2)"),
  logLine("1.2.3.4", "20/Nov/2026", "/pricing", 200, "Mozilla/5.0 (compatible; GPTBot/1.2)"),
  logLine("5.6.7.8", "21/Nov/2026", "/", 200, "Mozilla/5.0 (compatible; PerplexityBot/1.0)"),
  logLine("5.6.7.8", "21/Nov/2026", "/blog", 404, "claude-bot"),
  logLine("9.9.9.9", "21/Nov/2026", "/", 200, "Mozilla/5.0 (Windows NT 10.0) Chrome"),
  "not a log line",
];

describe("createAiBotLogsHandler", () => {
  let root: string;
  let imports: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "ai-bot-logs-"));
    imports = join(root, "imports");
    await mkdir(imports);
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  async function importFixture(options: {
    lines?: string[];
    projectId?: string;
    originalName?: string;
    path?: string | null;
  } = {}) {
    const { store, state } = createMemoryStore();
    const path = options.path === undefined
      ? join(imports, "access.log")
      : options.path;
    if (path !== null) {
      await writeFile(path, (options.lines ?? BOT_LINES).join("\n"));
    }
    const importFileId = "33333333-3333-4333-8333-333333333333";
    state.importFiles.set(importFileId, {
      id: importFileId,
      projectId: options.projectId ?? PROJECT_ID,
      kind: "generic",
      originalName: options.originalName ?? "access.log",
      path,
    });
    const { ctx, job } = createTestContext({
      kind: "ai_bot_logs",
      payload: { projectId: PROJECT_ID, importFileId },
      env: { UPLOAD_DIR: root },
    });
    return { store, state, ctx, job, path, importFileId };
  }

  it("фильтрует AI-ботов и агрегирует по дням/ботам/URL", async () => {
    const { store, state, ctx, job, importFileId } = await importFixture();
    const result = await createAiBotLogsHandler(store).handle(ctx);
    expect(result).toEqual({ completeness: 1 });

    const report = state.manifests.get(job.runId)?.aiBotLogs as AiBotLogsReport;
    expect(report.totalLines).toBe(6);
    expect(report.matchedLines).toBe(4);
    expect(report.byDay).toEqual([
      { day: "2026-11-20", hits: 2 },
      { day: "2026-11-21", hits: 2 },
    ]);
    expect(report.byBot[0]).toMatchObject({ bot: "GPTBot", hits: 2, uniqueIps: 1 });
    expect(report.topPages[0]).toMatchObject({ url: "/", hits: 2 });
    expect(report.file).toBe("access.log");
    expect(report.importFileId).toBe(importFileId);
    expect(JSON.stringify(report)).not.toContain(root);
    expect(report.notes).toHaveLength(0);
  });

  it("нет ботов в логе — честная note и completeness 0", async () => {
    const { store, state, ctx, job } = await importFixture({
      lines: [logLine("9.9.9.9", "20/Nov/2026", "/", 200, "Googlebot/2.1")],
    });
    const result = await createAiBotLogsHandler(store).handle(ctx);
    expect(result).toEqual({ completeness: 0 });
    const report = state.manifests.get(job.runId)?.aiBotLogs as AiBotLogsReport;
    expect(report.matchedLines).toBe(0);
    expect(report.notes[0]).toContain("AI-ботов в логе не найдено");
  });

  it("отклоняет filePath и отсутствующий importFileId", async () => {
    const { store, ctx } = await importFixture();
    for (const payload of [
      { projectId: PROJECT_ID, filePath: "C:/secret.log" },
      { projectId: PROJECT_ID },
      { projectId: PROJECT_ID, importFileId: "33333333-3333-4333-8333-333333333333", filePath: "C:/secret.log" },
    ]) {
      const { ctx: invalidCtx } = createTestContext({ kind: "ai_bot_logs", payload });
      await expect(createAiBotLogsHandler(store).handle(invalidCtx)).rejects.toMatchObject({ code: "validation" });
    }
    expect(ctx.job.payload).not.toHaveProperty("filePath");
  });

  it("отклоняет импорт другого проекта", async () => {
    const { store, ctx } = await importFixture({ projectId: OTHER_PROJECT_ID });
    await expect(createAiBotLogsHandler(store).handle(ctx)).rejects.toMatchObject({ code: "validation" });
  });

  it("отклоняет отсутствующий путь и путь вне uploads/imports", async () => {
    for (const path of [null, join(root, "outside.log")]) {
      const { store, ctx } = await importFixture({ path });
      await expect(createAiBotLogsHandler(store).handle(ctx)).rejects.toMatchObject({ code: "validation" });
    }
  });

  it.skipIf(process.platform === "win32")("отклоняет symlink даже внутрь uploads/imports", async () => {
    const { store, state, ctx, importFileId, path } = await importFixture();
    const link = join(imports, "linked.log");
    await symlink(path as string, link, "file");
    state.importFiles.get(importFileId)!.path = link;
    await expect(createAiBotLogsHandler(store).handle(ctx)).rejects.toMatchObject({ code: "validation" });
  });
});
