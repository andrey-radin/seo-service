-- F6 RLS: единый workspace через GUC `app.workspace_id`.
-- Web/worker выставляют GUC через createDb (APP_WORKSPACE_ID). Fail-closed: без GUC доступ запрещён.

ALTER TABLE projects ENABLE ROW LEVEL SECURITY;
CREATE POLICY projects_workspace_rls ON projects FOR ALL
USING (workspace_id = current_setting('app.workspace_id', true)::uuid);

ALTER TABLE runs ENABLE ROW LEVEL SECURITY;
CREATE POLICY runs_workspace_rls ON runs FOR ALL
USING (
  EXISTS (
    SELECT 1
    FROM projects
    WHERE projects.id = runs.project_id
      AND projects.workspace_id = current_setting('app.workspace_id', true)::uuid
  )
);

ALTER TABLE findings ENABLE ROW LEVEL SECURITY;
CREATE POLICY findings_workspace_rls ON findings FOR ALL
USING (
  EXISTS (
    SELECT 1
    FROM runs
    JOIN projects ON projects.id = runs.project_id
    WHERE runs.id = findings.run_id
      AND projects.workspace_id = current_setting('app.workspace_id', true)::uuid
  )
);

ALTER TABLE scores ENABLE ROW LEVEL SECURITY;
CREATE POLICY scores_workspace_rls ON scores FOR ALL
USING (
  EXISTS (
    SELECT 1
    FROM runs
    JOIN projects ON projects.id = runs.project_id
    WHERE runs.id = scores.run_id
      AND projects.workspace_id = current_setting('app.workspace_id', true)::uuid
  )
);

ALTER TABLE api_keys ENABLE ROW LEVEL SECURITY;
CREATE POLICY api_keys_workspace_rls ON api_keys FOR ALL
USING (workspace_id = current_setting('app.workspace_id', true)::uuid);

ALTER TABLE share_links ENABLE ROW LEVEL SECURITY;
CREATE POLICY share_links_workspace_rls ON share_links FOR ALL
USING (workspace_id = current_setting('app.workspace_id', true)::uuid);
