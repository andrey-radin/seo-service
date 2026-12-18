import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { isInsideReportsRoot, repoRootFrom } from "./reports-dir";

const created: string[] = [];

afterEach(() => {
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("repoRootFrom", () => {
  it("находит корень монорепо из вложенного cwd (apps/web)", () => {
    const root = repoRootFrom();
    expect(root).toBe(path.resolve(__dirname, "../../../.."));
  });
});

describe("isInsideReportsRoot", () => {
  it("разрешает файл внутри корня и отклоняет соседний каталог", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "seo-root-"));
    created.push(dir);
    const inside = path.join(dir, "run-1", "report.csv");
    const outside = path.join(path.dirname(dir), "secret.txt");
    expect(isInsideReportsRoot(inside, [dir])).toBe(true);
    expect(isInsideReportsRoot(outside, [dir])).toBe(false);
    expect(isInsideReportsRoot(dir, [dir])).toBe(false);
    // Несколько корней: файл из каталога worker-процесса тоже разрешён.
    const workerRoot = path.join(dir, "apps", "worker", "data", "reports");
    expect(isInsideReportsRoot(path.join(workerRoot, "r.xlsx"), [dir, workerRoot])).toBe(true);
  });
});
