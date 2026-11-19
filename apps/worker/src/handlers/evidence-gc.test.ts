import { describe, expect, it } from "vitest";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createEvidenceCas } from "../evidence/cas";
import { createMemoryStore, createTestContext } from "./test-support";
import { createEvidenceGcHandler, runEvidenceGc } from "./evidence-gc";

const NOW = new Date("2026-11-19T00:00:00.000Z");
const PAST = new Date("2026-09-01T00:00:00.000Z");
const FUTURE = new Date("2027-03-01T00:00:00.000Z");

function setup() {
  const root = mkdtempSync(join(tmpdir(), "seo-evidence-gc-"));
  const cas = createEvidenceCas(root);
  const { store, state } = createMemoryStore();
  return { root, cas, store, state };
}

function seedExpired(
  state: ReturnType<typeof createMemoryStore>["state"],
  cas: ReturnType<typeof createEvidenceCas>,
  options: { refcount?: number; expiresAt?: Date; path?: string } = {},
) {
  const object = cas.put(JSON.stringify({ url: "https://site.test/" }), { ext: "json" });
  state.evidence.set(object.sha256, {
    sha256: object.sha256,
    kind: "page",
    size: object.size,
    path: options.path ?? object.path,
    refcount: options.refcount ?? 0,
    expiresAt: options.expiresAt ?? PAST,
  });
  return object;
}

describe("runEvidenceGc", () => {
  it("удаляет истёкший объект без ссылок: сначала файл, потом строку", async () => {
    const { cas, store, state } = setup();
    const object = seedExpired(state, cas);

    const report = await runEvidenceGc(store, cas, {}, { now: () => NOW });

    expect(report.scanned).toBe(1);
    expect(report.deleted).toBe(1);
    expect(report.filesRemoved).toBe(1);
    expect(report.filesMissing).toBe(0);
    expect(report.bytesFreed).toBe(object.size);
    expect(existsSync(cas.locate(object.path))).toBe(false);
    expect(state.evidence.size).toBe(0);
  });

  it("не трогает объект со ссылками и объект с неистёкшим сроком", async () => {
    const { cas, store, state } = setup();
    const referenced = seedExpired(state, cas, { refcount: 1 });
    const fresh = cas.put("fresh", { ext: "json" });
    state.evidence.set(fresh.sha256, {
      sha256: fresh.sha256,
      kind: "page",
      size: fresh.size,
      path: fresh.path,
      refcount: 0,
      expiresAt: FUTURE,
    });

    const report = await runEvidenceGc(store, cas, {}, { now: () => NOW });

    expect(report.scanned).toBe(0);
    expect(report.deleted).toBe(0);
    expect(state.evidence.size).toBe(2);
    expect(existsSync(cas.locate(referenced.path))).toBe(true);
  });

  it("dryRun считает, но ничего не удаляет", async () => {
    const { cas, store, state } = setup();
    const object = seedExpired(state, cas);

    const report = await runEvidenceGc(store, cas, { dryRun: true }, { now: () => NOW });

    expect(report.dryRun).toBe(true);
    expect(report.scanned).toBe(1);
    expect(report.deleted).toBe(0);
    expect(report.filesRemoved).toBe(1);
    expect(report.bytesFreed).toBe(object.size);
    expect(report.notes.some((note) => note.includes("dryRun"))).toBe(true);
    expect(existsSync(cas.locate(object.path))).toBe(true);
    expect(state.evidence.size).toBe(1);
  });

  it("строка без файла удаляется, но помечается filesMissing", async () => {
    const { cas, store, state } = setup();
    const object = seedExpired(state, cas);
    // Имитируем падение между удалением файла и строки.
    const fs = await import("node:fs");
    fs.rmSync(cas.locate(object.path), { force: true });

    const report = await runEvidenceGc(store, cas, {}, { now: () => NOW });

    expect(report.filesMissing).toBe(1);
    expect(report.filesRemoved).toBe(0);
    expect(report.deleted).toBe(1);
    expect(report.notes.some((note) => note.includes("без файла"))).toBe(true);
    expect(state.evidence.size).toBe(0);
  });

  it("путь из БД вне корня CAS не удаляется, а попадает в warnings", async () => {
    const { cas, store, state } = setup();
    seedExpired(state, cas, { path: "../outside.json.gz" });

    const report = await runEvidenceGc(store, cas, {}, { now: () => NOW });

    expect(report.deleted).toBe(0);
    expect(report.warnings.some((warning) => warning.includes("отклонён"))).toBe(true);
    expect(state.evidence.size).toBe(1);
  });

  it("предупреждает при превышении лимита диска и соблюдает limit", async () => {
    const { cas, store, state } = setup();
    for (let index = 0; index < 3; index += 1) {
      const object = cas.put(`payload-${index}`, { ext: "json" });
      state.evidence.set(object.sha256, {
        sha256: object.sha256,
        kind: "page",
        size: object.size,
        path: object.path,
        refcount: 0,
        expiresAt: PAST,
      });
    }

    const limited = await runEvidenceGc(store, cas, { limit: 2 }, { now: () => NOW });
    expect(limited.scanned).toBe(2);
    expect(limited.deleted).toBe(2);
    expect(limited.notes.some((note) => note.includes("лимит 2"))).toBe(true);
  });

  it("предупреждает, когда после GC evidence всё ещё больше лимита", async () => {
    const { cas, store, state } = setup();
    // Живой объект со ссылкой остаётся и занимает диск — именно он и должен
    // поднять алерт, а не удалённый.
    const referenced = cas.put("still-referenced-payload", { ext: "json" });
    state.evidence.set(referenced.sha256, {
      sha256: referenced.sha256,
      kind: "page",
      size: referenced.size,
      path: referenced.path,
      refcount: 1,
      expiresAt: PAST,
    });

    const report = await runEvidenceGc(store, cas, { maxBytes: 1 }, { now: () => NOW });

    expect(report.deleted).toBe(0);
    expect(report.usage.overLimit).toBe(true);
    expect(report.warnings.some((warning) => warning.includes("больше лимита"))).toBe(true);
  });
});

describe("createEvidenceGcHandler", () => {
  it("пишет отчёт в manifest.evidenceGc и берёт dryRun из payload", async () => {
    const { cas, store, state } = setup();
    seedExpired(state, cas);
    const { ctx, job } = createTestContext({
      kind: "evidence_gc",
      payload: { dryRun: true },
    });

    const handler = createEvidenceGcHandler(store, { cas, now: () => NOW });
    const result = await handler.handle(ctx);

    expect(result?.completeness).toBe(1);
    const report = state.manifests.get(job.runId)?.evidenceGc as
      | { dryRun: boolean; scanned: number; deleted: number; usage: { objects: number } }
      | undefined;
    expect(report?.dryRun).toBe(true);
    expect(report?.scanned).toBe(1);
    expect(report?.deleted).toBe(0);
    expect(report?.usage.objects).toBe(1);
    expect(state.evidence.size).toBe(1);
  });
});
