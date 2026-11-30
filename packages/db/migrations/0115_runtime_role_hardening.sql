-- Deployment hardening: application connections must never own tenant tables.
--
-- Apply 0115 exactly once as postgres (or another superuser deployment admin),
-- never as seo or seo_migrator. A non-superuser CREATEROLE cannot create the
-- required BYPASSRLS helper. The migration runner uses
-- DEPLOYMENT_ADMIN_DATABASE_URL only for this file; all other migrations use
-- MIGRATION_DATABASE_URL. Prerequisites, created by the admin before the runner:
--   CREATE ROLE seo_migrator LOGIN PASSWORD '<migration password>'
--     NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION;
--   CREATE ROLE seo LOGIN PASSWORD '<runtime password>'
--     NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION;
-- DATABASE_URL connects as seo. MIGRATION_DATABASE_URL connects as seo_migrator
-- for subsequent migrations. The old seo NOCREATEROLE owner cannot bootstrap the
-- receiving role and must not run this migration.
--
-- seo_rls_helper is created below as NOLOGIN BYPASSRLS and owns only the three
-- pinned pre-auth lookup functions. It is never granted to runtime or migrator.

DO $$
DECLARE
  obj record;
  table_name text;
  bad record;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname = current_user AND rolsuper
  ) THEN
    RAISE EXCEPTION 'Apply 0115 once as postgres/superuser deployment admin, not as seo or seo_migrator';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'seo_migrator') THEN
    RAISE EXCEPTION 'Create the seo_migrator LOGIN role before applying runtime role hardening';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'seo') THEN
    RAISE EXCEPTION 'Create the seo runtime LOGIN role before applying runtime role hardening';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname = 'seo'
      AND (NOT rolcanlogin OR rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR rolreplication)
  ) THEN
    RAISE EXCEPTION 'The seo runtime role must be LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname = 'seo_migrator'
      AND (NOT rolcanlogin OR rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR rolreplication)
  ) THEN
    RAISE EXCEPTION 'The seo_migrator role must be LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION';
  END IF;

  -- Fail closed instead of silently leaving an old runtime membership in place.
  -- The recursive walk also catches membership through intermediary roles.
  WITH RECURSIVE runtime_membership(role_oid) AS (
    SELECT oid FROM pg_roles WHERE rolname = 'seo'
    UNION
    SELECT m.roleid FROM pg_auth_members m JOIN runtime_membership r ON m.member = r.role_oid
  )
  SELECT r.rolname INTO bad
  FROM runtime_membership m JOIN pg_roles r ON r.oid = m.role_oid
  WHERE r.rolsuper OR r.rolbypassrls OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication
     OR r.rolname IN ('seo_migrator', 'seo_rls_helper')
  LIMIT 1;
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'The seo runtime role has unsafe direct/transitive membership in %; revoke it as admin before retrying', bad.rolname;
  END IF;

  WITH RECURSIVE migrator_membership(role_oid) AS (
    SELECT oid FROM pg_roles WHERE rolname = 'seo_migrator'
    UNION
    SELECT m.roleid FROM pg_auth_members m JOIN migrator_membership r ON m.member = r.role_oid
  )
  SELECT r.rolname INTO bad
  FROM migrator_membership m JOIN pg_roles r ON r.oid = m.role_oid
  WHERE r.rolsuper OR r.rolbypassrls OR r.rolreplication
     OR r.rolname IN ('seo', 'seo_rls_helper')
  LIMIT 1;
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'The seo_migrator role has unsafe direct/transitive membership in %; revoke it as admin before retrying', bad.rolname;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'seo_rls_helper') THEN
    CREATE ROLE seo_rls_helper NOLOGIN BYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT;
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname = 'seo_rls_helper'
      AND (rolcanlogin OR NOT rolbypassrls OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolinherit)
  ) THEN
    RAISE EXCEPTION 'The seo_rls_helper role must be NOLOGIN NOINHERIT BYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM pg_auth_members m
    JOIN pg_roles granted ON granted.oid = m.roleid
    JOIN pg_roles member ON member.oid = m.member
    WHERE granted.rolname = 'seo_rls_helper' OR member.rolname = 'seo_rls_helper'
  ) THEN
    RAISE EXCEPTION 'The seo_rls_helper role must not grant or receive any role memberships';
  END IF;

  -- Transfer public objects currently controlled by the deploying admin/runtime/
  -- migrator, including pgvector objects if an earlier owner installed them.
  -- Objects already owned by another role (for example a trusted extension
  -- superuser) retain their owner. Runtime must never remain an object owner.
  FOR obj IN
    SELECT c.oid, c.relname, c.relkind
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind IN ('r','p','v','m','S','f')
      AND pg_get_userbyid(c.relowner) IN (current_user, 'seo', 'seo_migrator')
  LOOP
    CASE obj.relkind
      WHEN 'S' THEN EXECUTE format('ALTER SEQUENCE public.%I OWNER TO seo_migrator', obj.relname);
      WHEN 'v' THEN EXECUTE format('ALTER VIEW public.%I OWNER TO seo_migrator', obj.relname);
      WHEN 'm' THEN EXECUTE format('ALTER MATERIALIZED VIEW public.%I OWNER TO seo_migrator', obj.relname);
      ELSE EXECUTE format('ALTER TABLE public.%I OWNER TO seo_migrator', obj.relname);
    END CASE;
  END LOOP;

  FOR obj IN
    SELECT p.oid, p.proname, pg_get_function_identity_arguments(p.oid) AS args
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND pg_get_userbyid(p.proowner) IN (current_user, 'seo', 'seo_migrator')
  LOOP
    EXECUTE format('ALTER ROUTINE public.%I(%s) OWNER TO seo_migrator', obj.proname, obj.args);
  END LOOP;

  FOR obj IN
    SELECT t.oid, t.typname
    FROM pg_type t
    JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE n.nspname = 'public'
      AND t.typtype IN ('b','d','e')
      -- Array types cannot be altered independently; ownership follows the base type.
      AND t.typelem = 0
      AND pg_get_userbyid(t.typowner) IN (current_user, 'seo', 'seo_migrator')
  LOOP
    EXECUTE format('ALTER TYPE public.%I OWNER TO seo_migrator', obj.typname);
  END LOOP;

  EXECUTE format('ALTER DATABASE %I OWNER TO seo_migrator', current_database());
  ALTER SCHEMA public OWNER TO seo_migrator;

  -- The owner is subject to tenant policies too. Pre-auth reads run only through
  -- the dedicated BYPASSRLS helper owner, not through owner exemptions or a
  -- row_security=off setting on a seo_migrator-owned SECURITY DEFINER function.
  FOREACH table_name IN ARRAY ARRAY[
    'projects','runs','api_keys','share_links','findings','scores',
    'crawl_pages','crawl_links','reports','content_items','content_versions',
    'publications','content_schedules','provider_budgets'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', table_name);
  END LOOP;

  CREATE OR REPLACE FUNCTION public.broker_api_key_workspace(p_token_hash text)
  RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog AS $broker_fn$
    SELECT k.workspace_id
    FROM public.api_keys k
    JOIN public.users u ON u.id = k.user_id
    WHERE k.hashed = p_token_hash
      AND NOT k.disabled
      AND u.blocked_at IS NULL
      AND u.workspace_id = k.workspace_id
    LIMIT 1;
  $broker_fn$;

  CREATE OR REPLACE FUNCTION public.broker_share_workspace(p_token_hash text)
  RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog AS $broker_fn$
    SELECT s.workspace_id
    FROM public.share_links s
    WHERE s.token_hash = p_token_hash
      AND s.revoked_at IS NULL
      AND (s.expires_at IS NULL OR s.expires_at > now())
    LIMIT 1;
  $broker_fn$;

  CREATE OR REPLACE FUNCTION public.broker_run_workspace(p_run_id uuid)
  RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog AS $broker_fn$
    SELECT COALESCE(
      (SELECT p.workspace_id FROM public.runs r JOIN public.projects p ON p.id = r.project_id WHERE r.id = p_run_id),
      (SELECT u.workspace_id FROM public.runs r JOIN public.users u ON u.id = r.initiated_by WHERE r.id = p_run_id)
    );
  $broker_fn$;

  ALTER FUNCTION public.broker_api_key_workspace(text) OWNER TO seo_rls_helper;
  ALTER FUNCTION public.broker_share_workspace(text) OWNER TO seo_rls_helper;
  ALTER FUNCTION public.broker_run_workspace(uuid) OWNER TO seo_rls_helper;

  REVOKE CREATE ON SCHEMA public FROM PUBLIC;
  REVOKE ALL ON SCHEMA public FROM seo;
  GRANT USAGE ON SCHEMA public TO seo;
  GRANT ALL ON SCHEMA public TO seo_migrator;
  REVOKE ALL ON SCHEMA public FROM seo_rls_helper;
  GRANT USAGE ON SCHEMA public TO seo_rls_helper;
  EXECUTE format('REVOKE CREATE ON DATABASE %I FROM seo', current_database());
  EXECUTE format('REVOKE ALL ON DATABASE %I FROM seo', current_database());
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO seo', current_database());

  REVOKE ALL ON ALL TABLES IN SCHEMA public FROM seo;
  REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM seo;
  GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO seo;
  GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO seo;

  -- BYPASSRLS bypasses policies, not table ACLs. The non-login helper owner
  -- receives only schema USAGE and SELECT on the five tables its pinned reads use.
  REVOKE ALL ON ALL TABLES IN SCHEMA public FROM seo_rls_helper;
  REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM seo_rls_helper;
  GRANT SELECT ON public.api_keys, public.users, public.share_links, public.runs, public.projects TO seo_rls_helper;

  -- Runtime entry points are pinned broker lookups, the invoker-safe evidence
  -- recompute helper used by report_evidence_refs triggers, and trusted
  -- extension functions (for example pgvector casts/operators). Other
  -- application functions get no PUBLIC/runtime EXECUTE, including defaults.
  REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM seo;
  FOR obj IN
    SELECT p.oid, p.proname, p.prokind, pg_get_function_identity_arguments(p.oid) AS args
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND NOT EXISTS (
        SELECT 1 FROM pg_depend d
        WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e'
      )
  LOOP
    IF obj.prokind = 'p' THEN
      EXECUTE format('REVOKE ALL ON PROCEDURE public.%I(%s) FROM PUBLIC', obj.proname, obj.args);
    ELSE
      EXECUTE format('REVOKE ALL ON FUNCTION public.%I(%s) FROM PUBLIC', obj.proname, obj.args);
    END IF;
  END LOOP;
  GRANT EXECUTE ON FUNCTION public.broker_api_key_workspace(text) TO seo;
  GRANT EXECUTE ON FUNCTION public.broker_share_workspace(text) TO seo;
  GRANT EXECUTE ON FUNCTION public.broker_run_workspace(uuid) TO seo;
  GRANT EXECUTE ON FUNCTION public.recompute_report_evidence_complete(uuid) TO seo;

  -- Migration journals are not application data.
  REVOKE ALL ON TABLE public.schema_migrations FROM seo;
  IF to_regclass('public.__drizzle_migrations') IS NOT NULL THEN
    REVOKE ALL ON TABLE public.__drizzle_migrations FROM seo;
  END IF;

  ALTER DEFAULT PRIVILEGES FOR ROLE seo_migrator IN SCHEMA public
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO seo;
  ALTER DEFAULT PRIVILEGES FOR ROLE seo_migrator IN SCHEMA public
    GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO seo;
  ALTER DEFAULT PRIVILEGES FOR ROLE seo_migrator IN SCHEMA public
    REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
  ALTER DEFAULT PRIVILEGES FOR ROLE seo_migrator IN SCHEMA public
    REVOKE EXECUTE ON FUNCTIONS FROM seo;

  -- Fail closed if any critical tenant table is missing, has another owner, or
  -- is not both RLS-enabled and FORCE-enabled.
  IF (
    SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname IN (
        'projects','runs','api_keys','share_links','findings','scores',
        'crawl_pages','crawl_links','reports','content_items','content_versions',
        'publications','content_schedules','provider_budgets'
      )
  ) <> 14 THEN
    RAISE EXCEPTION 'Runtime role hardening expected all 14 critical tenant tables';
  END IF;
  FOR bad IN
    SELECT c.relname, pg_get_userbyid(c.relowner) AS owner, c.relrowsecurity, c.relforcerowsecurity
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname IN (
        'projects','runs','api_keys','share_links','findings','scores',
        'crawl_pages','crawl_links','reports','content_items','content_versions',
        'publications','content_schedules','provider_budgets'
      )
      AND (pg_get_userbyid(c.relowner) <> 'seo_migrator' OR NOT c.relrowsecurity OR NOT c.relforcerowsecurity)
  LOOP
    RAISE EXCEPTION 'Unsafe tenant table %: owner=%, rls=%, force_rls=%', bad.relname, bad.owner, bad.relrowsecurity, bad.relforcerowsecurity;
  END LOOP;

  IF pg_get_userbyid((SELECT nspowner FROM pg_namespace WHERE nspname = 'public')) <> 'seo_migrator' THEN
    RAISE EXCEPTION 'The public schema must be owned by seo_migrator';
  END IF;
  IF has_schema_privilege('seo', 'public', 'CREATE')
     OR has_database_privilege('seo', current_database(), 'CREATE') THEN
    RAISE EXCEPTION 'The seo runtime role must not have schema/database CREATE privileges';
  END IF;
  FOR bad IN
    SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r','p','v','m','f')
      AND has_table_privilege('seo', c.oid, 'TRUNCATE')
  LOOP
    RAISE EXCEPTION 'The seo runtime role retains TRUNCATE on %', bad.relname;
  END LOOP;
  FOR bad IN
    SELECT p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' AS function_name
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND has_function_privilege('seo', p.oid, 'EXECUTE')
      AND p.oid NOT IN (
        'public.broker_api_key_workspace(text)'::regprocedure,
        'public.broker_share_workspace(text)'::regprocedure,
        'public.broker_run_workspace(uuid)'::regprocedure,
        'public.recompute_report_evidence_complete(uuid)'::regprocedure
      )
      AND NOT EXISTS (
        SELECT 1 FROM pg_depend d
        WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e'
      )
  LOOP
    RAISE EXCEPTION 'The seo runtime role has unapproved EXECUTE on %', bad.function_name;
  END LOOP;
END;
$$;
