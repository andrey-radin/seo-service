-- Read-only post-deploy verification. Expected result: zero rows.
-- Run as postgres/deployment admin after 0115_runtime_role_hardening.sql:
--   psql "$DEPLOYMENT_ADMIN_DATABASE_URL" -v ON_ERROR_STOP=1 -f infra/sql/verify-rls.sql
WITH RECURSIVE
critical_tables(name) AS (
  VALUES
    ('projects'), ('runs'), ('api_keys'), ('share_links'),
    ('findings'), ('scores'), ('crawl_pages'), ('crawl_links'), ('reports'),
    ('content_items'), ('content_versions'), ('publications'),
    ('content_schedules'), ('provider_budgets')
),
approved_helpers(name, args) AS (
  VALUES
    ('broker_api_key_workspace', 'text'),
    ('broker_share_workspace', 'text'),
    ('broker_run_workspace', 'uuid'),
    ('broker_claim_jobs', 'text, text, integer'),
    ('broker_is_job_cancel_requested', 'uuid'),
    ('broker_reclaim_jobs', 'integer, text')
),
approved_execution(name, args) AS (
  SELECT name, args FROM approved_helpers
  UNION ALL
  VALUES ('recompute_report_evidence_complete', 'uuid')
),
helper_read_tables(name) AS (
  VALUES ('api_keys'), ('users'), ('share_links'), ('runs'), ('projects'), ('jobs')
),
helper_update_tables(name) AS (
  VALUES ('runs'), ('jobs')
),
runtime_roles(role_oid) AS (
  SELECT oid FROM pg_roles WHERE rolname = 'seo'
  UNION
  SELECT m.roleid FROM pg_auth_members m JOIN runtime_roles r ON m.member = r.role_oid
),
migrator_roles(role_oid) AS (
  SELECT oid FROM pg_roles WHERE rolname = 'seo_migrator'
  UNION
  SELECT m.roleid FROM pg_auth_members m JOIN migrator_roles r ON m.member = r.role_oid
)
SELECT 'runtime_role_missing' AS issue, 'seo'::text AS object, 'required LOGIN role is missing' AS detail
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'seo')
UNION ALL
SELECT 'runtime_role', r.rolname,
  format('login=%s super=%s bypass_rls=%s createdb=%s createrole=%s replication=%s',
    r.rolcanlogin, r.rolsuper, r.rolbypassrls, r.rolcreatedb, r.rolcreaterole, r.rolreplication)
FROM runtime_roles m JOIN pg_roles r ON r.oid = m.role_oid
WHERE r.rolsuper OR r.rolbypassrls OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication
   OR r.rolname IN ('seo_migrator', 'seo_rls_helper')
   OR (r.rolname = 'seo' AND NOT r.rolcanlogin)
UNION ALL
SELECT 'migrator_role_missing', 'seo_migrator'::text, 'required LOGIN role is missing'
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'seo_migrator')
UNION ALL
SELECT 'migrator_role', r.rolname,
  format('login=%s super=%s bypass_rls=%s createdb=%s createrole=%s replication=%s',
    r.rolcanlogin, r.rolsuper, r.rolbypassrls, r.rolcreatedb, r.rolcreaterole, r.rolreplication)
FROM migrator_roles m JOIN pg_roles r ON r.oid = m.role_oid
WHERE r.rolsuper OR r.rolbypassrls OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication
   OR r.rolname IN ('seo', 'seo_rls_helper')
   OR (r.rolname = 'seo_migrator' AND NOT r.rolcanlogin)
UNION ALL
SELECT 'helper_role', 'seo_rls_helper'::text,
  format('login=%s inherit=%s super=%s bypass_rls=%s createdb=%s createrole=%s replication=%s',
    r.rolcanlogin, r.rolinherit, r.rolsuper, r.rolbypassrls, r.rolcreatedb, r.rolcreaterole, r.rolreplication)
FROM pg_roles r
WHERE r.rolname = 'seo_rls_helper'
  AND (r.rolcanlogin OR r.rolinherit OR NOT r.rolbypassrls OR r.rolsuper
       OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication)
UNION ALL
SELECT 'helper_role_missing', 'seo_rls_helper'::text, 'required NOLOGIN BYPASSRLS function owner is missing'
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'seo_rls_helper')
UNION ALL
SELECT 'helper_role_membership', member.rolname,
  format('granted=%s member=%s grantor=%s', granted.rolname, member.rolname, pg_get_userbyid(m.grantor))
FROM pg_auth_members m
JOIN pg_roles granted ON granted.oid = m.roleid
JOIN pg_roles member ON member.oid = m.member
WHERE granted.rolname = 'seo_rls_helper' OR member.rolname = 'seo_rls_helper'
UNION ALL
SELECT 'helper_schema_usage', 'public', 'seo_rls_helper needs USAGE for SECURITY DEFINER table reads'
WHERE NOT COALESCE(has_schema_privilege(to_regrole('seo_rls_helper'), 'public', 'USAGE'), false)
UNION ALL
SELECT 'helper_table_read_missing', h.name, 'seo_rls_helper needs SELECT for its pinned broker lookup'
FROM helper_read_tables h
WHERE to_regclass(format('public.%I', h.name)) IS NULL
   OR NOT COALESCE(has_table_privilege(to_regrole('seo_rls_helper'), to_regclass(format('public.%I', h.name)), 'SELECT'), false)
UNION ALL
SELECT 'helper_table_write', c.relname, 'seo_rls_helper has privileges beyond pinned broker reads/claim updates'
FROM helper_read_tables h
JOIN pg_class c ON c.oid = to_regclass(format('public.%I', h.name))
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND (
    COALESCE(has_table_privilege(to_regrole('seo_rls_helper'), c.oid, 'INSERT'), false)
    OR COALESCE(has_table_privilege(to_regrole('seo_rls_helper'), c.oid, 'DELETE'), false)
    OR COALESCE(has_table_privilege(to_regrole('seo_rls_helper'), c.oid, 'TRUNCATE'), false)
    OR COALESCE(has_table_privilege(to_regrole('seo_rls_helper'), c.oid, 'REFERENCES'), false)
    OR COALESCE(has_table_privilege(to_regrole('seo_rls_helper'), c.oid, 'TRIGGER'), false)
    OR (
      COALESCE(has_table_privilege(to_regrole('seo_rls_helper'), c.oid, 'UPDATE'), false)
      AND NOT EXISTS (SELECT 1 FROM helper_update_tables u WHERE u.name = h.name)
    )
  )
UNION ALL
SELECT 'database_owner', d.datname, format('owner=%s', pg_get_userbyid(d.datdba))
FROM pg_database d
WHERE d.datname = current_database() AND pg_get_userbyid(d.datdba) <> 'seo_migrator'
UNION ALL
SELECT 'runtime_database_ddl', current_database(), 'CREATE'
WHERE has_database_privilege(to_regrole('seo'), current_database(), 'CREATE')
UNION ALL
SELECT 'runtime_schema_owner', n.nspname, format('owner=%s', pg_get_userbyid(n.nspowner))
FROM pg_namespace n
WHERE n.nspname = 'public' AND pg_get_userbyid(n.nspowner) <> 'seo_migrator'
UNION ALL
SELECT 'runtime_schema_ddl', n.nspname, 'CREATE'
FROM pg_namespace n
WHERE n.nspname = 'public' AND has_schema_privilege(to_regrole('seo'), n.oid, 'CREATE')
UNION ALL
SELECT 'missing_tenant_table', t.name, 'expected RLS-enabled FORCE table owned by seo_migrator'
FROM critical_tables t
WHERE to_regclass(format('public.%I', t.name)) IS NULL
UNION ALL
SELECT 'unsafe_tenant_table', c.relname,
  format('owner=%s rls=%s force_rls=%s', pg_get_userbyid(c.relowner), c.relrowsecurity, c.relforcerowsecurity)
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
JOIN critical_tables t ON t.name = c.relname
WHERE n.nspname = 'public'
  AND (pg_get_userbyid(c.relowner) <> 'seo_migrator' OR NOT c.relrowsecurity OR NOT c.relforcerowsecurity)
UNION ALL
SELECT 'runtime_object_ownership', c.relname, pg_get_userbyid(c.relowner)
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND pg_get_userbyid(c.relowner) = 'seo'
UNION ALL
SELECT 'runtime_function_ownership', p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')',
  pg_get_userbyid(p.proowner)
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public' AND pg_get_userbyid(p.proowner) = 'seo'
UNION ALL
SELECT 'runtime_type_ownership', t.typname, pg_get_userbyid(t.typowner)
FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
WHERE n.nspname = 'public' AND pg_get_userbyid(t.typowner) = 'seo'
UNION ALL
SELECT 'runtime_ddl_privilege', c.relname, 'TRUNCATE'
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relkind IN ('r','p','v','m','f')
  AND has_table_privilege(to_regrole('seo'), c.oid, 'TRUNCATE')
UNION ALL
SELECT 'runtime_journal_privilege', c.relname,
  concat_ws(',',
    CASE WHEN has_table_privilege(to_regrole('seo'), c.oid, 'SELECT') THEN 'SELECT' END,
    CASE WHEN has_table_privilege(to_regrole('seo'), c.oid, 'INSERT') THEN 'INSERT' END,
    CASE WHEN has_table_privilege(to_regrole('seo'), c.oid, 'UPDATE') THEN 'UPDATE' END,
    CASE WHEN has_table_privilege(to_regrole('seo'), c.oid, 'DELETE') THEN 'DELETE' END,
    CASE WHEN has_table_privilege(to_regrole('seo'), c.oid, 'TRUNCATE') THEN 'TRUNCATE' END
  )
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relname IN ('schema_migrations', '__drizzle_migrations')
  AND has_table_privilege(to_regrole('seo'), c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
UNION ALL
SELECT 'unsafe_broker_helper', h.name || '(' || h.args || ')',
  format('owner=%s definer=%s config=%s', pg_get_userbyid(p.proowner), p.prosecdef, p.proconfig)
FROM approved_helpers h
LEFT JOIN pg_proc p ON p.oid = to_regprocedure(format('public.%I(%s)', h.name, h.args))
WHERE p.oid IS NULL
   OR pg_get_userbyid(p.proowner) <> 'seo_rls_helper'
   OR NOT p.prosecdef
   OR p.proconfig IS NULL
   OR NOT (p.proconfig @> ARRAY['search_path=pg_catalog'])
   OR p.proconfig @> ARRAY['row_security=off']
UNION ALL
SELECT 'missing_runtime_function_execute', h.name || '(' || h.args || ')', 'seo needs EXECUTE on the approved runtime function'
FROM approved_execution h
WHERE to_regprocedure(format('public.%I(%s)', h.name, h.args)) IS NULL
   OR NOT COALESCE(has_function_privilege(to_regrole('seo'), to_regprocedure(format('public.%I(%s)', h.name, h.args)), 'EXECUTE'), false)
UNION ALL
SELECT 'unapproved_function_execute', p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')',
  pg_get_userbyid(p.proowner)
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND has_function_privilege(to_regrole('seo'), p.oid, 'EXECUTE')
  AND NOT EXISTS (
    SELECT 1 FROM approved_execution h
    WHERE p.oid = to_regprocedure(format('public.%I(%s)', h.name, h.args))
  )
  AND NOT EXISTS (
    SELECT 1 FROM pg_depend d
    WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e'
  )
UNION ALL
SELECT 'runtime_default_function_execute', pg_get_userbyid(d.defaclrole),
  format('grantee=%s privilege=%s', CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END, a.privilege_type)
FROM pg_default_acl d
CROSS JOIN LATERAL aclexplode(d.defaclacl) a
JOIN pg_namespace n ON n.oid = d.defaclnamespace
WHERE n.nspname = 'public'
  AND d.defaclobjtype = 'f'
  AND a.privilege_type = 'EXECUTE'
  AND (a.grantee = 0 OR a.grantee IN (SELECT role_oid FROM runtime_roles));
