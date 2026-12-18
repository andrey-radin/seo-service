-- P0 §3.2/§11: complete fail-closed tenant isolation on pre-content tables.
--
-- Runtime contract: every checked-out connection has app.workspace_id set by
-- packages/db/src/client.ts. Missing/invalid GUC yields no rows. Existing 0104
-- policies are replaced with explicit WITH CHECK so cross-tenant writes fail.
--
-- Identity/bootstrap tables (workspaces/users/auth_*) and global audit/catalog
-- tables are intentionally outside this migration. jobs/jobs_archive are the
-- cross-workspace broker queue; their tenant-facing operations run after the
-- worker resolves the run workspace. Content/publication/scheduling tables are
-- owned by 0109..0111 and receive their policies there.
--
-- FORCE is enabled only on ordinary tenant tables at this stage. projects/runs/
-- api_keys/share_links remain non-FORCED while runtime is not yet an owner, so
-- the narrow SECURITY DEFINER lookup helpers can authenticate before a workspace
-- is known. 0115 transfers those helpers to a dedicated NOLOGIN BYPASSRLS owner
-- and then FORCE-enables these four tables as well. Helpers return only a
-- workspace UUID, use a pinned search_path, and never accept a caller workspace.

DO $$
DECLARE
  table_name text;
BEGIN
  -- Tables carrying workspace_id directly.
  FOREACH table_name IN ARRAY ARRAY[
    'projects','credentials','api_keys','share_links','provider_budgets',
    'llm_policy','llm_settings','notification_rules'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', table_name || '_workspace_rls', table_name);
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR ALL USING (workspace_id = current_setting(''app.workspace_id'', true)::uuid) WITH CHECK (workspace_id = current_setting(''app.workspace_id'', true)::uuid)',
      table_name || '_workspace_rls', table_name
    );
  END LOOP;

  -- Ordinary direct-workspace tables are safe to FORCE: no pre-auth lookup or
  -- cross-workspace broker operation needs to bypass their policy.
  FOREACH table_name IN ARRAY ARRAY[
    'credentials','provider_budgets','llm_policy','llm_settings','notification_rules'
  ] LOOP
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', table_name);
  END LOOP;

  -- Project-owned data.
  FOREACH table_name IN ARRAY ARRAY[
    'traffic_daily','webmaster_daily','index_checks','filter_checks','todo_tasks',
    'project_events','project_snapshots','project_integrations','browser_sessions',
    'neuro_prompt_sets','neuro_metrics_daily','pipelines','keyword_sets','url_groups',
    'wordstat_results','suggest_cache','serp_cache','import_files','import_mappings',
    'clusters','competitor_candidates','project_competitors','competitor_snapshots',
    'embedding_vectors','llm_cache'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', table_name || '_workspace_rls', table_name);
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR ALL USING (EXISTS (SELECT 1 FROM projects p WHERE p.id = %I.project_id AND p.workspace_id = current_setting(''app.workspace_id'', true)::uuid)) WITH CHECK (EXISTS (SELECT 1 FROM projects p WHERE p.id = %I.project_id AND p.workspace_id = current_setting(''app.workspace_id'', true)::uuid))',
      table_name || '_workspace_rls', table_name, table_name, table_name
    );
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', table_name);
  END LOOP;

  -- Run-owned data. A service run has no project; its initiating user's
  -- workspace remains the tenant boundary.
  FOREACH table_name IN ARRAY ARRAY[
    'findings','scores','crawl_pages','crawl_links','reports'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', table_name || '_workspace_rls', table_name);
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR ALL USING (EXISTS (SELECT 1 FROM runs r LEFT JOIN projects p ON p.id = r.project_id LEFT JOIN users u ON u.id = r.initiated_by WHERE r.id = %I.run_id AND COALESCE(p.workspace_id, u.workspace_id) = current_setting(''app.workspace_id'', true)::uuid)) WITH CHECK (EXISTS (SELECT 1 FROM runs r LEFT JOIN projects p ON p.id = r.project_id LEFT JOIN users u ON u.id = r.initiated_by WHERE r.id = %I.run_id AND COALESCE(p.workspace_id, u.workspace_id) = current_setting(''app.workspace_id'', true)::uuid))',
      table_name || '_workspace_rls', table_name, table_name, table_name
    );
  END LOOP;

  ALTER TABLE runs ENABLE ROW LEVEL SECURITY;
  DROP POLICY IF EXISTS runs_workspace_rls ON runs;
  CREATE POLICY runs_workspace_rls ON runs FOR ALL
  USING (COALESCE(
    (SELECT p.workspace_id FROM projects p WHERE p.id = runs.project_id),
    (SELECT u.workspace_id FROM users u WHERE u.id = runs.initiated_by)
  ) = current_setting('app.workspace_id', true)::uuid)
  WITH CHECK (COALESCE(
    (SELECT p.workspace_id FROM projects p WHERE p.id = runs.project_id),
    (SELECT u.workspace_id FROM users u WHERE u.id = runs.initiated_by)
  ) = current_setting('app.workspace_id', true)::uuid);

  -- User-owned tenant data (identity tables themselves remain available to
  -- better-auth before a workspace is known).
  FOREACH table_name IN ARRAY ARRAY[
    'acceptances','credits','notifications','notification_prefs'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', table_name || '_workspace_rls', table_name);
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR ALL USING (EXISTS (SELECT 1 FROM users u WHERE u.id = %I.user_id AND u.workspace_id = current_setting(''app.workspace_id'', true)::uuid)) WITH CHECK (EXISTS (SELECT 1 FROM users u WHERE u.id = %I.user_id AND u.workspace_id = current_setting(''app.workspace_id'', true)::uuid))',
      table_name || '_workspace_rls', table_name, table_name, table_name
    );
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', table_name);
  END LOOP;

  -- Run ledger can also be written before a run exists (run_id is nullable).
  -- Such rows must carry the workspace in meta; callers cannot rely on NULL.
  ALTER TABLE provider_usage_ledger ENABLE ROW LEVEL SECURITY;
  DROP POLICY IF EXISTS provider_usage_ledger_workspace_rls ON provider_usage_ledger;
  CREATE POLICY provider_usage_ledger_workspace_rls ON provider_usage_ledger FOR ALL
  USING (
    (meta->>'workspaceId') = current_setting('app.workspace_id', true)
    OR EXISTS (
      SELECT 1 FROM runs r
      LEFT JOIN projects p ON p.id = r.project_id
      LEFT JOIN users u ON u.id = r.initiated_by
      WHERE r.id = provider_usage_ledger.run_id
        AND COALESCE(p.workspace_id, u.workspace_id) = current_setting('app.workspace_id', true)::uuid
    )
  )
  WITH CHECK (
    (meta->>'workspaceId') = current_setting('app.workspace_id', true)
    OR EXISTS (
      SELECT 1 FROM runs r
      LEFT JOIN projects p ON p.id = r.project_id
      LEFT JOIN users u ON u.id = r.initiated_by
      WHERE r.id = provider_usage_ledger.run_id
        AND COALESCE(p.workspace_id, u.workspace_id) = current_setting('app.workspace_id', true)::uuid
    )
  );
  ALTER TABLE provider_usage_ledger FORCE ROW LEVEL SECURITY;

  ALTER TABLE credit_ledger ENABLE ROW LEVEL SECURITY;
  DROP POLICY IF EXISTS credit_ledger_workspace_rls ON credit_ledger;
  CREATE POLICY credit_ledger_workspace_rls ON credit_ledger FOR ALL
  USING (
    EXISTS (SELECT 1 FROM users u WHERE u.id = credit_ledger.user_id AND u.workspace_id = current_setting('app.workspace_id', true)::uuid)
    OR EXISTS (
      SELECT 1 FROM runs r LEFT JOIN projects p ON p.id = r.project_id
      LEFT JOIN users u ON u.id = r.initiated_by
      WHERE r.id = credit_ledger.run_id AND COALESCE(p.workspace_id, u.workspace_id) = current_setting('app.workspace_id', true)::uuid
    )
  )
  WITH CHECK (
    EXISTS (SELECT 1 FROM users u WHERE u.id = credit_ledger.user_id AND u.workspace_id = current_setting('app.workspace_id', true)::uuid)
    OR EXISTS (
      SELECT 1 FROM runs r LEFT JOIN projects p ON p.id = r.project_id
      LEFT JOIN users u ON u.id = r.initiated_by
      WHERE r.id = credit_ledger.run_id AND COALESCE(p.workspace_id, u.workspace_id) = current_setting('app.workspace_id', true)::uuid
    )
  );
  ALTER TABLE credit_ledger FORCE ROW LEVEL SECURITY;

  ALTER TABLE share_link_views ENABLE ROW LEVEL SECURITY;
  DROP POLICY IF EXISTS share_link_views_workspace_rls ON share_link_views;
  CREATE POLICY share_link_views_workspace_rls ON share_link_views FOR ALL
  USING (EXISTS (SELECT 1 FROM share_links s WHERE s.id = share_link_views.link_id AND s.workspace_id = current_setting('app.workspace_id', true)::uuid))
  WITH CHECK (EXISTS (SELECT 1 FROM share_links s WHERE s.id = share_link_views.link_id AND s.workspace_id = current_setting('app.workspace_id', true)::uuid));
  ALTER TABLE share_link_views FORCE ROW LEVEL SECURITY;
END;
$$;

-- Narrow pre-auth/broker lookups. They return no key/token/payload data.
CREATE OR REPLACE FUNCTION public.broker_api_key_workspace(p_token_hash text)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT k.workspace_id
  FROM public.api_keys k
  JOIN public.users u ON u.id = k.user_id
  WHERE k.hashed = p_token_hash
    AND NOT k.disabled
    AND u.blocked_at IS NULL
    AND u.workspace_id = k.workspace_id
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.broker_share_workspace(p_token_hash text)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT s.workspace_id
  FROM public.share_links s
  WHERE s.token_hash = p_token_hash
    AND s.revoked_at IS NULL
    AND (s.expires_at IS NULL OR s.expires_at > now())
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.broker_run_workspace(p_run_id uuid)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT COALESCE(
    (SELECT p.workspace_id FROM public.runs r JOIN public.projects p ON p.id = r.project_id WHERE r.id = p_run_id),
    (SELECT u.workspace_id FROM public.runs r JOIN public.users u ON u.id = r.initiated_by WHERE r.id = p_run_id)
  );
$$;

REVOKE ALL ON FUNCTION public.broker_api_key_workspace(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.broker_share_workspace(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.broker_run_workspace(uuid) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'seo') THEN
    GRANT EXECUTE ON FUNCTION public.broker_api_key_workspace(text) TO seo;
    GRANT EXECUTE ON FUNCTION public.broker_share_workspace(text) TO seo;
    GRANT EXECUTE ON FUNCTION public.broker_run_workspace(uuid) TO seo;
  END IF;
END;
$$;
