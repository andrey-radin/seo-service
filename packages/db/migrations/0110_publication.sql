-- Publication targets, PR attempts and content assets. No secrets are stored here.

CREATE TABLE publication_targets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  name text NOT NULL,
  adapter text NOT NULL DEFAULT 'github_pr',
  repository text NOT NULL,
  base_branch text NOT NULL DEFAULT 'main',
  content_path text NOT NULL DEFAULT 'content/articles',
  live_url text NOT NULL,
  credential_id uuid NOT NULL REFERENCES credentials(id) ON DELETE RESTRICT,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT publication_targets_adapter_chk CHECK (adapter = 'github_pr'),
  CONSTRAINT publication_targets_repo_chk CHECK (repository ~ '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$'),
  CONSTRAINT publication_targets_path_chk CHECK (content_path !~ '(^/|(^|/)\.\.(/|$))')
);
CREATE UNIQUE INDEX publication_targets_project_repo_path_uq ON publication_targets(project_id, repository, content_path);
CREATE INDEX publication_targets_workspace_project_idx ON publication_targets(workspace_id, project_id);

CREATE TABLE publications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
  item_id uuid NOT NULL REFERENCES content_items(id) ON DELETE RESTRICT,
  target_id uuid NOT NULL REFERENCES publication_targets(id) ON DELETE RESTRICT,
  version_id uuid NOT NULL REFERENCES content_versions(id) ON DELETE RESTRICT,
  operation text NOT NULL DEFAULT 'publish',
  status text NOT NULL DEFAULT 'planned',
  branch text,
  pr_number integer,
  pr_url text,
  commit_sha text,
  live_verified_at timestamptz,
  idempotency_key text NOT NULL,
  requested_by uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  CONSTRAINT publications_operation_chk CHECK (operation IN ('publish','rollback')),
  CONSTRAINT publications_status_chk CHECK (status IN ('planned','publishing','pr_open','verifying','published','failed','rolled_back'))
);
CREATE UNIQUE INDEX publications_workspace_idempotency_uq ON publications(workspace_id, idempotency_key);
CREATE INDEX publications_workspace_item_idx ON publications(workspace_id, item_id, created_at);

CREATE TABLE publication_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
  publication_id uuid NOT NULL REFERENCES publications(id) ON DELETE CASCADE,
  attempt_no integer NOT NULL,
  status text NOT NULL,
  request jsonb NOT NULL DEFAULT '{}'::jsonb,
  response jsonb NOT NULL DEFAULT '{}'::jsonb,
  error text,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  CONSTRAINT publication_attempts_status_chk CHECK (status IN ('started','succeeded','failed'))
);
CREATE UNIQUE INDEX publication_attempts_publication_no_uq ON publication_attempts(publication_id, attempt_no);

CREATE TABLE content_assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
  item_id uuid NOT NULL REFERENCES content_items(id) ON DELETE RESTRICT,
  version_id uuid REFERENCES content_versions(id) ON DELETE RESTRICT,
  kind text NOT NULL,
  path text NOT NULL,
  url text,
  alt text,
  license text,
  mime_type text,
  width integer,
  height integer,
  status text NOT NULL DEFAULT 'missing',
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT content_assets_kind_chk CHECK (kind IN ('cover','inline')),
  CONSTRAINT content_assets_status_chk CHECK (status IN ('ready','missing','invalid'))
);
CREATE INDEX content_assets_workspace_item_idx ON content_assets(workspace_id, item_id);

DO $$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'publication_targets','publications','publication_attempts','content_assets'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', table_name);
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR ALL USING (workspace_id = current_setting(''app.workspace_id'', true)::uuid) WITH CHECK (workspace_id = current_setting(''app.workspace_id'', true)::uuid)',
      table_name || '_workspace_rls', table_name
    );
  END LOOP;
END;
$$;
