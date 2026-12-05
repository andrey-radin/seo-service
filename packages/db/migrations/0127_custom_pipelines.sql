-- Спека pipeline-formalization: пользовательские декларативные пайплайны.
-- Head-таблица + иммутабельные версии spec; run ссылается на версию через
-- frozen plan (manifest.pipelinePlan), старые запуски не зависят от правок.

CREATE TABLE IF NOT EXISTS custom_pipelines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
  project_id uuid NOT NULL,
  name text NOT NULL,
  description text,
  status text NOT NULL DEFAULT 'active',
  current_version integer NOT NULL DEFAULT 0,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT custom_pipelines_status_chk CHECK (status IN ('active','disabled')),
  CONSTRAINT custom_pipelines_name_chk CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  CONSTRAINT custom_pipelines_project_tenant_fk FOREIGN KEY (workspace_id, project_id)
    REFERENCES projects(workspace_id, id) ON DELETE CASCADE,
  CONSTRAINT custom_pipelines_creator_tenant_fk FOREIGN KEY (workspace_id, created_by)
    REFERENCES users(workspace_id, id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX IF NOT EXISTS custom_pipelines_ws_name_uq
  ON custom_pipelines(workspace_id, project_id, lower(name)) WHERE status <> 'disabled';
CREATE UNIQUE INDEX IF NOT EXISTS custom_pipelines_workspace_id_id_uq
  ON custom_pipelines(workspace_id, id);
CREATE INDEX IF NOT EXISTS custom_pipelines_project_idx ON custom_pipelines(project_id);

CREATE TABLE IF NOT EXISTS custom_pipeline_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  pipeline_id uuid NOT NULL REFERENCES custom_pipelines(id) ON DELETE CASCADE,
  version integer NOT NULL,
  spec jsonb NOT NULL,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT custom_pipeline_versions_uq UNIQUE (pipeline_id, version),
  CONSTRAINT custom_pipeline_versions_pipeline_tenant_fk FOREIGN KEY (workspace_id, pipeline_id)
    REFERENCES custom_pipelines(workspace_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS custom_pipeline_versions_pipeline_idx
  ON custom_pipeline_versions(pipeline_id, version DESC);

-- RLS: workspace-уровень, как у content_schedules (0109..0111 паттерн).
ALTER TABLE custom_pipelines ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS custom_pipelines_workspace_rls ON custom_pipelines;
CREATE POLICY custom_pipelines_workspace_rls ON custom_pipelines FOR ALL
  USING (workspace_id = current_setting('app.workspace_id', true)::uuid)
  WITH CHECK (workspace_id = current_setting('app.workspace_id', true)::uuid);
ALTER TABLE custom_pipelines FORCE ROW LEVEL SECURITY;

ALTER TABLE custom_pipeline_versions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS custom_pipeline_versions_workspace_rls ON custom_pipeline_versions;
CREATE POLICY custom_pipeline_versions_workspace_rls ON custom_pipeline_versions FOR ALL
  USING (workspace_id = current_setting('app.workspace_id', true)::uuid)
  WITH CHECK (workspace_id = current_setting('app.workspace_id', true)::uuid);
ALTER TABLE custom_pipeline_versions FORCE ROW LEVEL SECURITY;
