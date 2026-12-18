import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const migrationsDir = resolve(import.meta.dirname, "../migrations");
const hardening = readFileSync(resolve(migrationsDir, "0115_runtime_role_hardening.sql"), "utf8");
const verifier = readFileSync(resolve(import.meta.dirname, "../../../infra/sql/verify-rls.sql"), "utf8");
const runner = readFileSync(resolve(import.meta.dirname, "migrate.ts"), "utf8");
const integration = readFileSync(
  resolve(import.meta.dirname, "repos/content-tenant.integration.test.ts"),
  "utf8",
);
const installer = readFileSync(resolve(import.meta.dirname, "../../../infra/install-linux.sh"), "utf8");
const nextConfig = readFileSync(resolve(import.meta.dirname, "../../../apps/web/next.config.ts"), "utf8");
const workerRun = readFileSync(resolve(import.meta.dirname, "../../../apps/worker/src/run.ts"), "utf8");
const readyz = readFileSync(resolve(import.meta.dirname, "../../../apps/web/src/app/api/readyz/route.ts"), "utf8");
const adminOverview = readFileSync(resolve(import.meta.dirname, "../../../apps/web/src/app/admin/page.tsx"), "utf8");
const runtimeScripts = [
  "apps/worker/scripts/smoke-metrika.ts",
  "apps/worker/scripts/llm-catalog-sync.ts",
  "apps/worker/scripts/e2e-tool-run.ts",
  "apps/worker/scripts/e2e-quick-audit.ts",
  "apps/worker/scripts/e2e-full-diagnostics.ts",
  "apps/worker/scripts/e2e-evidence-gc.ts",
  "packages/llm/scripts/smoke.ts",
  "packages/retrieval/scripts/chat-eval.ts",
].map((path) => ({ path, source: readFileSync(resolve(import.meta.dirname, "../../../", path), "utf8") }));

const CRITICAL_TABLES = [
  "projects",
  "runs",
  "api_keys",
  "share_links",
  "findings",
  "scores",
  "crawl_pages",
  "crawl_links",
  "reports",
  "content_items",
  "content_versions",
  "publications",
  "content_schedules",
  "provider_budgets",
];

function tableList(sql: string, marker: string): string[] {
  const section = sql.split(marker)[1];
  expect(section, `missing SQL section: ${marker}`).toBeDefined();
  const match = [...section!.matchAll(/IN\s*\(([^)]+)\)/gs)]
    .find((candidate) => candidate[1]?.includes("'projects'"));
  expect(match, `missing table list in: ${marker}`).not.toBeUndefined();
  const body = match![1];
  expect(body).toBeDefined();
  return body!.split(",").map((name) => name.trim().replace(/^'|'$/g, ""));
}

describe("runtime role hardening deployment contract", () => {
  it("uses a dedicated non-login BYPASSRLS owner for all pre-auth helpers", () => {
    expect(hardening).toMatch(/CREATE ROLE seo_rls_helper[^;]*NOLOGIN[^;]*BYPASSRLS[^;]*NOSUPERUSER/s);
    for (const [helper, signature] of [
      ["broker_api_key_workspace", "text"],
      ["broker_share_workspace", "text"],
      ["broker_run_workspace", "uuid"],
    ]) {
      expect(hardening).toContain(`ALTER FUNCTION public.${helper}(${signature}) OWNER TO seo_rls_helper`);
    }
    expect(hardening).toMatch(/OWNER TO seo_rls_helper/);
    expect(hardening).not.toContain("row_security = off");
    expect(hardening).not.toContain("AS $$");
    expect(hardening.match(/\$broker_fn\$/g)).toHaveLength(6);
    expect(hardening).not.toMatch(/GRANT seo_migrator TO/);
  });

  it("checks the exact tenant table list, including enabled and forced RLS", () => {
    expect(tableList(hardening, "-- Fail closed if any critical tenant table")).toEqual(CRITICAL_TABLES);
    const assertion = hardening.split("-- Fail closed if any critical tenant table")[1]!;
    expect(assertion).toContain("c.relrowsecurity");
    expect(assertion).toContain("c.relforcerowsecurity");
    expect(assertion).toContain("pg_get_userbyid(c.relowner) <> 'seo_migrator'");
  });

  it("removes direct schema/DDL rights and future default function execution", () => {
    expect(hardening).toMatch(/REVOKE ALL ON SCHEMA public FROM seo/);
    expect(hardening).toContain("ALTER SCHEMA public OWNER TO seo_migrator");
    expect(hardening).toMatch(/REVOKE CREATE ON DATABASE/);
    expect(hardening).toMatch(/ALTER DEFAULT PRIVILEGES[\s\S]*REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC/);
    expect(hardening).toMatch(/ALTER DEFAULT PRIVILEGES[\s\S]*REVOKE EXECUTE ON FUNCTIONS FROM seo/);
    expect(hardening).toContain("has_schema_privilege('seo'");
    expect(hardening).toContain("GRANT EXECUTE ON FUNCTION public.recompute_report_evidence_complete(uuid) TO seo");
    expect(hardening).toContain("'public.recompute_report_evidence_complete(uuid)'::regprocedure");
    expect(hardening).toContain("GRANT USAGE ON SCHEMA public TO seo_rls_helper");
    expect(hardening).toContain("GRANT SELECT ON public.api_keys, public.users, public.share_links, public.runs, public.projects TO seo_rls_helper");
    expect(verifier).toContain("helper_read_tables(name)");
    expect(verifier).toContain("helper_table_read_missing");
    expect(verifier).toContain("helper_table_write");
    expect(verifier).toContain("approved_execution(name, args)");
    expect(verifier).toContain("('recompute_report_evidence_complete', 'uuid')");
    expect(verifier).toContain("('broker_claim_jobs', 'text, text, integer')");
    expect(verifier).toContain("helper_update_tables(name)");
    expect(verifier).toContain("VALUES ('runs'), ('jobs')");
  });

  it("keeps trusted extension ACLs without leaving extension objects owned by runtime", () => {
    expect(hardening).not.toContain("REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC");
    expect(hardening).toMatch(/REVOKE ALL ON FUNCTION public\.%I\(%s\) FROM PUBLIC/);
    for (const ownerColumn of ["c.relowner", "p.proowner", "t.typowner"]) {
      expect(hardening).not.toMatch(new RegExp(
        `pg_get_userbyid\\(${ownerColumn.replace(".", "\\.")}\\) IN \\(current_user, 'seo', 'seo_migrator'\\)\\s*AND NOT EXISTS`,
      ));
    }
    expect(hardening).toContain("t.typtype IN ('b','d','e')");
    expect(hardening).toContain("AND t.typelem = 0");
    expect(verifier).toContain("runtime_type_ownership");
    expect(verifier).toMatch(/NOT EXISTS[\s\S]*pg_depend[\s\S]*deptype = 'e'/);
  });

  it("requires a superuser hardening admin and keeps the helper role unshared", () => {
    expect(hardening).toMatch(/WHERE rolname = current_user AND rolsuper/);
    expect(hardening).not.toContain("rolsuper OR rolcreaterole");
    expect(hardening).toMatch(/member\.rolname = 'seo_rls_helper'/);
    expect(verifier).toMatch(/member\.rolname = 'seo_rls_helper'/);
    expect(verifier).toMatch(/granted\.rolname = 'seo_rls_helper'/);
  });

  it("requires an admin-only hardening connection and privileged backup/preflight URLs", () => {
    expect(runner).toContain("DEPLOYMENT_ADMIN_DATABASE_URL");
    expect(runner).toContain("BACKUP_DATABASE_URL");
    expect(runner).toContain("PREFLIGHT_DATABASE_URL");
    expect(runner).not.toMatch(/MIGRATION_DATABASE_URL\s*\?\?\s*process\.env\.DATABASE_URL/);
    expect(runner).toContain("BEGIN READ ONLY");
    expect(runner).toContain("application_name: \"seo-migrate-preflight\"");
    expect(runner).toContain('const LEGACY_QUEUE_SETTLEMENT_MIGRATION = "0119_queue_settlement_state.sql"');
    expect(runner).toContain("await applyPendingMigrations(client, pendingMigrations, hardeningAdminUrl)");
    expect(runner).toContain("pending.some((file) => PRIVILEGED_MIGRATIONS.has(file))");
    expect(runner).toContain("await migrationClient.query(sqlText)");
    expect(runner).toContain("await runPreflight(requirePreflightDatabaseUrl(urls.preflight))");
    expect(runner).toContain("if (backupUrl) await backupDatabase(backupUrl)");
  });

  it("verifies stored migration checksums and runs the admin RLS verifier after hardening", () => {
    expect(runner).toContain("SELECT name, checksum FROM schema_migrations");
    expect(runner).toContain("assertAppliedMigrationChecksums(");
    expect(runner).toContain("await runRlsVerifier(");
    expect(runner).toContain("verify-rls.sql");
    expect(runner).toMatch(/runRlsVerifier[\s\S]*rolsuper[\s\S]*rows\.length/);
  });

  it("keeps privileged URLs out of web/worker environments and runtime readiness", () => {
    expect(workerRun).toContain("loadRuntimeDotEnv(defaultDotEnvPaths())");
    expect(nextConfig).toContain("loadRuntimeDotEnv([rootEnv])");
    for (const script of runtimeScripts) {
      expect(script.source, script.path).toContain("loadRuntimeDotEnv(");
      expect(script.source, script.path).not.toMatch(/\bloadDotEnv\(/);
    }
    expect(runner).toContain("loadDotEnv(defaultDotEnvPaths())");
    expect(adminOverview).not.toContain("appliedMigrations");
    expect(installer).not.toContain("EnvironmentFile=$ENV_FILE");
    expect(installer.match(/EnvironmentFile=\$RUNTIME_ENV/g)).toHaveLength(2);
    expect(installer).toContain("MIGRATION_DATABASE_URL|DEPLOYMENT_ADMIN_DATABASE_URL|BACKUP_DATABASE_URL|PREFLIGHT_DATABASE_URL");
    expect(readyz).not.toContain("appliedMigrations");
    expect(readyz).not.toContain("migrations_unavailable");
    expect(readyz).toContain("migrations: null");
  });

  it("fails closed when a public tenant table or approved function is absent", () => {
    expect(verifier).toContain("to_regclass(format('public.%I', t.name)) IS NULL");
    expect(verifier).toMatch(/to_regprocedure\(format\('public\.%I\(%s\)', h\.name, h\.args\)\) IS NULL/);
    expect(verifier).toMatch(/COALESCE\(has_function_privilege\(to_regrole\('seo'\), to_regprocedure/);
  });

  it("verifies transitive role privileges, schema ownership, helper ownership and function ACLs", () => {
    expect(verifier).toContain("WITH RECURSIVE");
    expect(verifier).toContain("runtime_roles(role_oid)");
    expect(verifier).toContain("pg_auth_members");
    expect(verifier).toContain("has_schema_privilege");
    expect(verifier).toContain("has_database_privilege");
    expect(verifier).toContain("relrowsecurity");
    expect(verifier).toContain("seo_rls_helper");
    expect(verifier).toContain("has_function_privilege");
    expect(verifier).toContain("pg_default_acl");
  });

  it("requires an independent admin URL and the exact 14-table integration assertion", () => {
    expect(integration).toContain("process.env.TEST_DATABASE_ADMIN_URL");
    expect(integration).not.toMatch(/TEST_DATABASE_ADMIN_URL\s*\?\?\s*DATABASE_URL/);
    expect(integration).toContain("describe.skipIf(!DATABASE_URL || !ADMIN_DATABASE_URL)");
    expect(tableList(integration, "AND c.relname ")).toEqual(CRITICAL_TABLES);
    expect(integration).toContain("BEGIN");
    expect(integration).toContain("fixturesCommitted");
    expect(integration).toContain('code: "42501"');
    expect(integration).toContain('code: "23503"');
    expect(integration).toContain('constraint: "content_keyword_claims_version_tenant_fk"');
  });
});
