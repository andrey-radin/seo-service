import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  ContentConflictError,
  contentItems,
  createDb,
  transitionContentItem,
  type DbHandle,
} from "../index";

const DATABASE_URL = process.env.TEST_DATABASE_URL;
const ADMIN_DATABASE_URL = process.env.TEST_DATABASE_ADMIN_URL;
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

describe.skipIf(!DATABASE_URL || !ADMIN_DATABASE_URL)("content tenant boundaries (PostgreSQL integration)", () => {
  let handle: DbHandle;
  let client: Client;
  let adminClient: Client;
  let workspaceA: string;
  let workspaceB: string;
  let userA: string;
  let userB: string;
  let projectA: string;
  let projectB: string;
  let itemA: string;
  let itemB: string;
  let fixturesCommitted = false;
  let setupFailed = false;

  beforeAll(async () => {
    workspaceA = randomUUID();
    workspaceB = randomUUID();
    userA = randomUUID();
    userB = randomUUID();
    projectA = randomUUID();
    projectB = randomUUID();
    itemA = randomUUID();
    itemB = randomUUID();
    handle = createDb(DATABASE_URL!);
    client = new Client({ connectionString: DATABASE_URL });
    adminClient = new Client({ connectionString: ADMIN_DATABASE_URL });

    try {
      await client.connect();
      await adminClient.connect();
      const runtimeIdentity = await client.query<{
        role: string;
        canlogin: boolean;
        superuser: boolean;
        bypassrls: boolean;
        createdb: boolean;
        createrole: boolean;
        replication: boolean;
      }>(`
        SELECT current_user AS role, rolcanlogin AS canlogin, rolsuper AS superuser,
               rolbypassrls AS bypassrls, rolcreatedb AS createdb,
               rolcreaterole AS createrole, rolreplication AS replication
        FROM pg_roles WHERE rolname = current_user
      `);
      const runtimeRole = runtimeIdentity.rows[0];
      if (!runtimeRole || !runtimeRole.canlogin || runtimeRole.superuser || runtimeRole.bypassrls
        || runtimeRole.createdb || runtimeRole.createrole || runtimeRole.replication) {
        throw new Error("TEST_DATABASE_URL must use LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION");
      }
      const unsafeMembership = await client.query<{ role: string }>(`
        WITH RECURSIVE runtime_roles(role_oid) AS (
          SELECT oid FROM pg_roles WHERE rolname = current_user
          UNION
          SELECT m.roleid FROM pg_auth_members m JOIN runtime_roles r ON m.member = r.role_oid
        )
        SELECT r.rolname AS role FROM runtime_roles rr JOIN pg_roles r ON r.oid = rr.role_oid
        WHERE r.rolsuper OR r.rolbypassrls OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication
           OR r.rolname IN ('seo_migrator', 'seo_rls_helper')
      `);
      expect(unsafeMembership.rowCount).toBe(0);

      const adminRole = await adminClient.query<{ role: string; superuser: boolean; bypassrls: boolean }>(`
        SELECT current_user AS role, rolsuper AS superuser, rolbypassrls AS bypassrls
        FROM pg_roles WHERE rolname = current_user
      `);
      if (!adminRole.rows[0] || (!adminRole.rows[0].superuser && !adminRole.rows[0].bypassrls)) {
        throw new Error("TEST_DATABASE_ADMIN_URL must use a superuser or BYPASSRLS role for the independent FK probe");
      }
      if (adminRole.rows[0].role === runtimeRole.role) {
        throw new Error("TEST_DATABASE_ADMIN_URL must be independent from TEST_DATABASE_URL");
      }

      // All fixture rows become visible together, or none do. Cleanup is enabled
      // only after this admin transaction commits successfully.
      await adminClient.query("BEGIN");
      try {
        await adminClient.query(
          "INSERT INTO workspaces (id, name) VALUES ($1, 'Tenant A'), ($2, 'Tenant B')",
          [workspaceA, workspaceB],
        );
        await adminClient.query(
          `INSERT INTO users (id, workspace_id, email, name)
           VALUES ($1, $2, $3, 'Tenant A'), ($4, $5, $6, 'Tenant B')`,
          [userA, workspaceA, `a-${userA}@example.test`, userB, workspaceB, `b-${userB}@example.test`],
        );
        await adminClient.query(
          `INSERT INTO projects (id, workspace_id, owner_id, name, domain)
           VALUES ($1, $2, $3, 'A', $4), ($5, $6, $7, 'B', $8)`,
          [projectA, workspaceA, userA, `a-${workspaceA}.example.test`, projectB, workspaceB, userB, `b-${workspaceB}.example.test`],
        );
        await adminClient.query(
          `INSERT INTO content_items (id, workspace_id, project_id, slug, owner_id)
           VALUES ($1, $2, $3, 'item-a', $4), ($5, $6, $7, 'item-b', $8)`,
          [itemA, workspaceA, projectA, userA, itemB, workspaceB, projectB, userB],
        );
        await adminClient.query("COMMIT");
        fixturesCommitted = true;
      } catch (error) {
        await adminClient.query("ROLLBACK").catch(() => undefined);
        throw error;
      }
    } catch (error) {
      setupFailed = true;
      throw error;
    }
  }, 30_000);

  afterAll(async () => {
    let cleanupError: unknown;
    try {
      if (fixturesCommitted) {
        await adminClient.query("BEGIN");
        try {
          await adminClient.query("DELETE FROM content_items WHERE id = ANY($1::uuid[])", [[itemA, itemB]]);
          await adminClient.query("DELETE FROM projects WHERE id = ANY($1::uuid[])", [[projectA, projectB]]);
          await adminClient.query("DELETE FROM users WHERE id = ANY($1::uuid[])", [[userA, userB]]);
          await adminClient.query("DELETE FROM workspaces WHERE id = ANY($1::uuid[])", [[workspaceA, workspaceB]]);
          await adminClient.query("COMMIT");
        } catch (error) {
          await adminClient.query("ROLLBACK").catch(() => undefined);
          throw error;
        }
      }
    } catch (error) {
      cleanupError = error;
    } finally {
      // Close every pool/client even when fixture cleanup fails. A setup failure
      // remains the primary error instead of being replaced by a close failure.
      const closes = await Promise.allSettled([
        client?.end(),
        adminClient?.end(),
        handle?.close(),
      ]);
      const closeError = closes.find((result) => result.status === "rejected");
      if (!cleanupError && closeError?.status === "rejected") cleanupError = closeError.reason;
    }
    if (cleanupError && !setupFailed) throw cleanupError;
  }, 30_000);

  it("keeps the runtime role outside ownership and forces RLS on all 14 tenant tables", async () => {
    const identity = await client.query<{ role: string }>("SELECT current_user AS role");
    const tables = await client.query<{ name: string; owner: string; rls: boolean; force: boolean }>(`
      SELECT c.relname AS name, pg_get_userbyid(c.relowner) AS owner,
             c.relrowsecurity AS rls, c.relforcerowsecurity AS force
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relname IN ('projects','runs','api_keys','share_links','findings','scores','crawl_pages','crawl_links','reports','content_items','content_versions','publications','content_schedules','provider_budgets')
    `);
    expect(tables.rowCount).toBe(CRITICAL_TABLES.length);
    expect(tables.rows.map((table) => table.name).sort()).toEqual([...CRITICAL_TABLES].sort());
    for (const table of tables.rows) {
      expect(table.owner).not.toBe(identity.rows[0]!.role);
      expect(table.owner).toBe("seo_migrator");
      expect(table.rls).toBe(true);
      expect(table.force).toBe(true);
    }
  });

  it("rejects a stale optimistic transition instead of overwriting a newer revision", async () => {
    await handle.withWorkspace(workspaceA, async () => {
      const [item] = await handle.db.select().from(contentItems).where(eq(contentItems.id, itemA));
      expect(item?.status).toBe("planned");
      await transitionContentItem(handle.db, {
        itemId: itemA,
        expectedRevision: item!.revision,
        expectedStatus: "planned",
        targetStatus: "reserved",
      });
      await expect(transitionContentItem(handle.db, {
        itemId: itemA,
        expectedRevision: item!.revision,
        expectedStatus: "planned",
        targetStatus: "blocked",
      })).rejects.toBeInstanceOf(ContentConflictError);
    });
  });

  it("rejects a version whose item belongs to another workspace through its composite FK", async () => {
    await client.query("BEGIN");
    try {
      await client.query("SELECT set_config('app.workspace_id', $1, true)", [workspaceA]);
      await expect(client.query(
        `INSERT INTO content_versions
          (workspace_id, item_id, version_no, stage, content, content_hash, schema_version)
         VALUES ($1, $2, 1, 'plan', '{}'::jsonb, $3, 'content-plan.v1')`,
        [workspaceA, itemB, "a".repeat(64)],
      )).rejects.toMatchObject({
        code: "23503",
        constraint: "content_versions_item_tenant_fk",
      });
    } finally {
      await client.query("ROLLBACK");
    }
  });

  it("rejects a cross-tenant keyword claim through its direct RLS policy", async () => {
    await client.query("BEGIN");
    try {
      await client.query("SELECT set_config('app.workspace_id', $1, true)", [workspaceB]);
      const version = await client.query<{ id: string }>(
        `INSERT INTO content_versions
          (workspace_id, item_id, version_no, stage, content, content_hash, schema_version)
         VALUES ($1, $2, 1, 'plan', '{}'::jsonb, $3, 'content-plan.v1') RETURNING id`,
        [workspaceB, itemB, "b".repeat(64)],
      );
      const versionId = version.rows[0]!.id;
      await client.query(
        "INSERT INTO content_keyword_claims (workspace_id, version_id, phrase) VALUES ($1, $2, 'seo')",
        [workspaceB, versionId],
      );
      await client.query("SELECT set_config('app.workspace_id', $1, true)", [workspaceA]);
      const visible = await client.query("SELECT id FROM content_keyword_claims WHERE version_id = $1", [versionId]);
      expect(visible.rowCount).toBe(0);

      // Version B is visible in context B, but the claim's own workspace is A.
      // A non-BYPASSRLS runtime role must be stopped by the direct policy.
      await client.query("SELECT set_config('app.workspace_id', $1, true)", [workspaceB]);
      await expect(client.query(
        "INSERT INTO content_keyword_claims (workspace_id, version_id, phrase) VALUES ($1, $2, 'tenant-mismatch')",
        [workspaceA, versionId],
      )).rejects.toMatchObject({ code: "42501" });
    } finally {
      await client.query("ROLLBACK");
    }
  });

  it("rejects a cross-tenant keyword claim through its composite FK independently of RLS", async () => {
    await adminClient.query("BEGIN");
    try {
      await adminClient.query("SELECT set_config('app.workspace_id', $1, true)", [workspaceB]);
      const version = await adminClient.query<{ id: string }>(
        `INSERT INTO content_versions
          (workspace_id, item_id, version_no, stage, content, content_hash, schema_version)
         VALUES ($1, $2, 1, 'plan', '{}'::jsonb, $3, 'content-plan.v1') RETURNING id`,
        [workspaceB, itemB, "d".repeat(64)],
      );
      const versionId = version.rows[0]!.id;
      const visibleVersion = await adminClient.query("SELECT id FROM content_versions WHERE id = $1", [versionId]);
      expect(visibleVersion.rowCount).toBe(1);
      await expect(adminClient.query(
        "INSERT INTO content_keyword_claims (workspace_id, version_id, phrase) VALUES ($1, $2, 'tenant-mismatch-fk')",
        [workspaceA, versionId],
      )).rejects.toMatchObject({
        code: "23503",
        constraint: "content_keyword_claims_version_tenant_fk",
      });
    } finally {
      await adminClient.query("ROLLBACK");
    }
  });

  it("rejects a content version linked to another tenant's run", async () => {
    await client.query("BEGIN");
    try {
      await client.query("SELECT set_config('app.workspace_id', $1, true)", [workspaceB]);
      const run = await client.query<{ id: string }>(
        "INSERT INTO runs (kind, initiated_by) VALUES ('tool', $1) RETURNING id",
        [userB],
      );
      await client.query("SELECT set_config('app.workspace_id', $1, true)", [workspaceA]);
      await expect(client.query(
        `INSERT INTO content_versions
          (workspace_id, item_id, version_no, stage, content, content_hash, schema_version, run_id)
         VALUES ($1, $2, 1, 'plan', '{}'::jsonb, $3, 'content-plan.v1', $4)`,
        [workspaceA, itemA, "c".repeat(64), run.rows[0]!.id],
      )).rejects.toMatchObject({
        code: "P0001",
        message: "content run belongs to another workspace",
      });
    } finally {
      await client.query("ROLLBACK");
    }
  });
});
