import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import * as migrationRunner from "./migrate";

const claimMigrationPath = resolve(import.meta.dirname, "../migrations/0118_queue_claim_broker.sql");
const reclaimMigrationPath = resolve(import.meta.dirname, "../migrations/0121_queue_reclaim_broker.sql");
const reclaimFixMigrationPath = resolve(import.meta.dirname, "../migrations/0122_queue_reclaim_broker_fix.sql");
const reclaimQualificationMigrationPath = resolve(import.meta.dirname, "../migrations/0123_queue_reclaim_broker_qualification.sql");
const verifierPath = resolve(import.meta.dirname, "../../../infra/sql/verify-rls.sql");
const runnerPath = resolve(import.meta.dirname, "./migrate.ts");

/** Remove comments while preserving quoted literals and dollar-quoted bodies. */
function executableSql(source: string): string {
  let result = "";
  let index = 0;
  let blockDepth = 0;
  let quote: "'" | '"' | null = null;
  let dollarTag = "";

  while (index < source.length) {
    const char = source[index]!;
    const next = source[index + 1];
    if (blockDepth > 0) {
      if (char === "/" && next === "*") {
        blockDepth += 1;
        index += 2;
      } else if (char === "*" && next === "/") {
        blockDepth -= 1;
        index += 2;
      } else {
        result += " ";
        index += 1;
      }
      continue;
    }
    if (quote) {
      result += char;
      index += 1;
      if (char === quote) {
        if (source[index] === quote) {
          result += source[index];
          index += 1;
        } else {
          quote = null;
        }
      }
      continue;
    }
    if (dollarTag) {
      if (source.startsWith(dollarTag, index)) {
        result += dollarTag;
        index += dollarTag.length;
        dollarTag = "";
      } else if (char === "-" && next === "-") {
        while (index < source.length && source[index] !== "\n") index += 1;
        result += " ";
      } else if (char === "/" && next === "*") {
        blockDepth = 1;
        index += 2;
        result += " ";
      } else {
        result += char;
        index += 1;
      }
      continue;
    }
    if (char === "-" && next === "-") {
      while (index < source.length && source[index] !== "\n") index += 1;
      result += " ";
      continue;
    }
    if (char === "/" && next === "*") {
      blockDepth = 1;
      index += 2;
      result += " ";
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      result += char;
      index += 1;
      continue;
    }
    if (char === "$") {
      const tag = source.slice(index).match(/^\$[A-Za-z_][A-Za-z0-9_]*\$/)?.[0];
      if (tag) {
        dollarTag = tag;
        result += tag;
        index += tag.length;
        continue;
      }
    }
    result += char;
    index += 1;
  }
  return result.replace(/\s+/g, " ").trim();
}

describe("cross-workspace queue claim broker migration contract", () => {
  it("defines one pinned, minimally granted SECURITY DEFINER claim function", () => {
    expect(existsSync(claimMigrationPath)).toBe(true);
    const sql = executableSql(readFileSync(claimMigrationPath, "utf8"));
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.broker_claim_jobs\(\s*p_lane text,\s*p_worker_id text,\s*p_limit integer\s*\)/);
    expect(sql).toMatch(/RETURNS TABLE[\s\S]*LANGUAGE plpgsql[\s\S]*SECURITY DEFINER[\s\S]*SET search_path = pg_catalog/);
    expect(sql).toContain("OWNER TO seo_rls_helper");
    expect(sql).toContain("REVOKE ALL ON FUNCTION public.broker_claim_jobs(text, text, integer) FROM PUBLIC");
    expect(sql).toContain("REVOKE ALL ON FUNCTION public.broker_claim_jobs(text, text, integer) FROM seo_migrator");
    expect(sql).toContain("GRANT EXECUTE ON FUNCTION public.broker_claim_jobs(text, text, integer) TO seo");
    expect(sql).toContain("GRANT SELECT, UPDATE ON public.jobs, public.runs TO seo_rls_helper");
    expect(sql).not.toMatch(/GRANT\s+BYPASSRLS[\s\S]*TO\s+seo\b/i);
    expect(sql).not.toContain("row_security = off");
    expect(sql).toContain("FOR UPDATE OF j SKIP LOCKED");
    expect(sql).toContain("r.status IN ('queued', 'running')");
  });
});

describe("cross-workspace queue reclaim broker migration contract", () => {
  it("keeps stale recovery inside one pinned, minimally granted SECURITY DEFINER function", () => {
    expect(existsSync(reclaimMigrationPath)).toBe(true);
    const sql = executableSql(readFileSync(reclaimMigrationPath, "utf8"));
    const broker = sql.match(
      /CREATE OR REPLACE FUNCTION public\.broker_reclaim_jobs\(\s*p_stale_minutes integer,\s*p_lane text\s*\) RETURNS TABLE \(id uuid, run_id uuid, died boolean\) LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS \$reclaim_fn\$ ([\s\S]*?) \$reclaim_fn\$;/,
    );

    expect(broker).not.toBeNull();
    const body = broker![1]!;
    for (const fragment of [
      "IF p_stale_minutes IS NULL OR p_stale_minutes < 0 THEN",
      "IF p_lane IS NOT NULL AND p_lane NOT IN ('service', 'browser') THEN",
      "WITH candidate_runs AS (",
      "j.status = 'running'",
      "j.heartbeat_at < now() - (p_stale_minutes || ' minutes')::interval",
      "j.status = 'dead' AND NOT j.credits_settled",
      "(p_lane IS NULL OR j.lane = p_lane)",
      "ORDER BY r.created_at, r.id",
      "FOR UPDATE OF r SKIP LOCKED",
      "reclaimed AS ( UPDATE public.jobs j",
      "SET status = CASE WHEN j.attempts >= j.max_attempts THEN 'dead' ELSE 'queued' END",
      "locked_by = NULL",
      "locked_at = NULL",
      "heartbeat_at = NULL",
      "r.id IN (SELECT id FROM candidate_runs)",
      "RETURNING j.id, j.run_id, (j.status = 'dead') AS died, j.created_at",
      "recovery AS (",
      "UNION ALL",
      "NOT j.credits_settled",
      "NOT EXISTS (SELECT 1 FROM reclaimed WHERE reclaimed.id = j.id)",
      "ORDER BY created_at, id, source_order",
    ]) {
      expect(body, fragment).toContain(fragment);
    }
    expect(body.match(/\(p_lane IS NULL OR j\.lane = p_lane\)/g)).toHaveLength(4);
    expect(body.match(/p_stale_minutes \|\| ' minutes'/g)).toHaveLength(2);
    expect(body).not.toMatch(/\bUPDATE\s+public\.runs\b/i);

    expect(sql).toContain("ALTER FUNCTION public.broker_reclaim_jobs(integer, text) OWNER TO seo_rls_helper;");
    expect(sql).toContain("REVOKE ALL ON FUNCTION public.broker_reclaim_jobs(integer, text) FROM PUBLIC;");
    expect(sql).toContain("REVOKE ALL ON FUNCTION public.broker_reclaim_jobs(integer, text) FROM seo_migrator;");
    expect(sql).toContain("GRANT EXECUTE ON FUNCTION public.broker_reclaim_jobs(integer, text) TO seo;");
    expect(sql).not.toMatch(/GRANT\s+BYPASSRLS[\s\S]*TO\s+seo\b/i);
    expect(sql).not.toContain("row_security = off");

    const verifier = readFileSync(verifierPath, "utf8");
    expect(verifier).toContain("('broker_reclaim_jobs', 'integer, text')");
    const runner = readFileSync(runnerPath, "utf8");
    expect(runner).toContain('const QUEUE_RECLAIM_BROKER_MIGRATION = "0121_queue_reclaim_broker.sql"');
    const classify = (migrationRunner as unknown as {
      requiresPrivilegedMigration?: (file: string) => boolean;
    }).requiresPrivilegedMigration;
    expect(classify).toBeTypeOf("function");
    expect(classify!("0121_queue_reclaim_broker.sql")).toBe(true);
  });

  it("replaces the reclaim broker with an unambiguous qualified recovery projection", () => {
    const sql = executableSql(readFileSync(reclaimFixMigrationPath, "utf8"));
    const broker = sql.match(
      /CREATE OR REPLACE FUNCTION public\.broker_reclaim_jobs\(\s*p_stale_minutes integer,\s*p_lane text\s*\) RETURNS TABLE \(id uuid, run_id uuid, died boolean\) LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS \$reclaim_fn\$ ([\s\S]*?) \$reclaim_fn\$;/,
    );
    expect(broker).not.toBeNull();
    const body = broker![1]!;
    expect(body).toContain("SELECT recovery.id, recovery.run_id, recovery.died FROM recovery");
    expect(body).toContain("ORDER BY recovery.created_at, recovery.id, recovery.source_order");
    expect(body).not.toMatch(/\bSELECT\s+id,\s*run_id,\s*died\s+FROM\s+recovery\b/i);
    expect(body).toContain("FOR UPDATE OF r SKIP LOCKED");
    expect(body).toContain("j.status = 'dead' AND NOT j.credits_settled");
    expect(sql).toContain("REVOKE ALL ON FUNCTION public.broker_reclaim_jobs(integer, text) FROM PUBLIC;");
    expect(sql).toContain("REVOKE ALL ON FUNCTION public.broker_reclaim_jobs(integer, text) FROM seo_migrator;");
    expect(sql).toContain("GRANT EXECUTE ON FUNCTION public.broker_reclaim_jobs(integer, text) TO seo;");
    expect(sql).not.toContain("row_security = off");

    const runner = readFileSync(runnerPath, "utf8");
    expect(runner).toContain('const QUEUE_RECLAIM_BROKER_FIX_MIGRATION = "0122_queue_reclaim_broker_fix.sql"');
    expect(runner).toContain("QUEUE_RECLAIM_BROKER_FIX_MIGRATION,");
    expect(migrationRunner.requiresPrivilegedMigration("0122_queue_reclaim_broker_fix.sql")).toBe(true);
  });

  it("qualifies the candidate CTE id against the PL/pgSQL output parameter", () => {
    const sql = executableSql(readFileSync(reclaimQualificationMigrationPath, "utf8"));
    expect(sql).toContain("r.id IN (SELECT candidate_runs.id FROM candidate_runs)");
    expect(sql).toContain("SELECT recovery.id, recovery.run_id, recovery.died FROM recovery");
    expect(sql).toContain("ORDER BY recovery.created_at, recovery.id, recovery.source_order");
    expect(sql).not.toMatch(/r\.id IN \(SELECT id FROM candidate_runs\)/);
    expect(migrationRunner.requiresPrivilegedMigration("0123_queue_reclaim_broker_qualification.sql")).toBe(true);
  });
});
