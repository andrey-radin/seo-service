import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/**
 * Атомарная запись JSON в файл через temp-файл + rename (0600).
 * Порт донорского lib/json-store.ts (seo-center, SHA 459da797..). См. THIRD_PARTY_NOTICES.md.
 *
 * Используется для evidence/reports, где важна консистентность при падении.
 */

export function writeJsonAtomic(path: string, value: unknown, mode = 0o600): void {
  const temporaryPath = `${path}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, { mode });
    chmodSync(temporaryPath, mode);
    renameSync(temporaryPath, path);
  } catch (error) {
    try {
      rmSync(temporaryPath, { force: true });
    } catch {
      /* ignore cleanup failure */
    }
    throw error;
  }
}
