import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const migrationPath = resolve(import.meta.dirname, "../migrations/0124_monitoring_schedules.sql");

describe("monitoring schedule migration contract", () => {
  it("expands the schedule kind check without dropping existing schedule data", () => {
    expect(existsSync(migrationPath)).toBe(true);
    const sql = readFileSync(migrationPath, "utf8");
    const normalized = sql.replace(/\s+/g, " ");
    expect(normalized).toContain("ALTER TABLE public.content_schedules DROP CONSTRAINT IF EXISTS content_schedules_kind_chk;");
    expect(normalized).toContain("ADD CONSTRAINT content_schedules_kind_chk CHECK (kind IN ('content_produce','content_release','monitoring','neuro_monitoring'));");
    expect(sql).not.toMatch(/DROP\s+TABLE/i);
  });
});
