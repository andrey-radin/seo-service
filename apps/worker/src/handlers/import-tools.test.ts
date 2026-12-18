import { mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createGenericImportHandler, createTopvisorImportHandler } from "./import-tools";
import { createMemoryStore, createTestContext } from "./test-support";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const IMPORT = "33333333-3333-4333-8333-333333333333";
const dir = path.join(os.tmpdir(), `seo-import-test-${process.pid}`);
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function seedFile(name: string, content: string) {
  await mkdir(dir, { recursive: true });
  const target = path.join(dir, name);
  await writeFile(target, content, "utf8");
  return target;
}

describe("импорт файлов (F-T1-01/02)", () => {
  it("универсальный импорт сохраняет набор фраз с минус-словами", async () => {
    const target = await seedFile("phrases.txt", "купить окна\nокна пластиковые\nмусор минус\n");
    const { store, state } = createMemoryStore();
    state.importFiles.set(IMPORT, {
      id: IMPORT,
      projectId: PROJECT,
      kind: "keywords",
      originalName: "phrases.txt",
      path: target,
    });
    const { ctx, job } = createTestContext({
      kind: "generic_import",
      payload: {
        projectId: PROJECT,
        kind: "keywords",
        files: [{ importFileId: IMPORT }],
        keywordSetName: "Тест",
        minusWords: ["минус"],
      },
    });
    const result = await createGenericImportHandler(store).handle(ctx);
    expect(result?.completeness).toBe(1);
    expect(state.keywordSets[0]?.phrases).toHaveLength(2);
    expect(state.manifests.get(job.runId)?.genericImport).toMatchObject({ rows: 2 });
  });

  it("TopVisor: dry-run не пишет позиции, обычный запуск пишет", async () => {
    const csv =
      "Запросы;Дата;Позиция\nкупить окна;2026-11-01;3\nокна пластиковые;2026-11-01;7\n";
    const target = await seedFile("topvisor.csv", csv);
    const { store, state } = createMemoryStore();
    state.importFiles.set(IMPORT, {
      id: IMPORT,
      projectId: PROJECT,
      kind: "topvisor",
      originalName: "topvisor.csv",
      path: target,
    });
    const payload = {
      projectId: PROJECT,
      files: [{ importFileId: IMPORT }],
      defaults: { region: "213", engine: "yandex", device: "desktop", date: "2026-11-01" },
    };
    const handler = createTopvisorImportHandler(store);
    const dry = createTestContext({ kind: "topvisor_import", payload: { ...payload, dryRun: true } });
    await handler.handle(dry.ctx);
    expect(state.topvisorPositions).toHaveLength(0);
    const real = createTestContext({ kind: "topvisor_import", payload: { ...payload, dryRun: false } });
    await handler.handle(real.ctx);
    expect(state.topvisorPositions[0]?.rows).toHaveLength(2);
  });
});
