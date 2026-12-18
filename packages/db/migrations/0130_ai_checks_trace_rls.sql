-- Трассировка ai_checks → запуск/повтор, RLS на ai_checks и neuro_prompts,
-- история canary.

ALTER TABLE ai_checks ADD COLUMN IF NOT EXISTS run_id uuid REFERENCES runs(id) ON DELETE SET NULL;
ALTER TABLE ai_checks ADD COLUMN IF NOT EXISTS repeat integer;
ALTER TABLE ai_checks DROP CONSTRAINT IF EXISTS ai_checks_repeat_chk;
ALTER TABLE ai_checks ADD CONSTRAINT ai_checks_repeat_chk CHECK (repeat IS NULL OR repeat >= 1);
CREATE INDEX IF NOT EXISTS ai_checks_run_idx ON ai_checks(run_id);

-- Tenant-таблицы под RLS: доступ через набор промптов → проект → workspace.
ALTER TABLE neuro_prompts ENABLE ROW LEVEL SECURITY;
ALTER TABLE neuro_prompts FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS neuro_prompts_workspace_rls ON neuro_prompts;
CREATE POLICY neuro_prompts_workspace_rls ON neuro_prompts FOR ALL
  USING (EXISTS (
    SELECT 1 FROM neuro_prompt_sets s
    JOIN projects p ON p.id = s.project_id
    WHERE s.id = neuro_prompts.set_id
      AND p.workspace_id = current_setting('app.workspace_id', true)::uuid
  ))
  WITH CHECK (EXISTS (
    SELECT 1 FROM neuro_prompt_sets s
    JOIN projects p ON p.id = s.project_id
    WHERE s.id = neuro_prompts.set_id
      AND p.workspace_id = current_setting('app.workspace_id', true)::uuid
  ));

ALTER TABLE ai_checks ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_checks FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ai_checks_workspace_rls ON ai_checks;
CREATE POLICY ai_checks_workspace_rls ON ai_checks FOR ALL
  USING (EXISTS (
    SELECT 1 FROM neuro_prompts np
    JOIN neuro_prompt_sets s ON s.id = np.set_id
    JOIN projects p ON p.id = s.project_id
    WHERE np.id = ai_checks.prompt_id
      AND p.workspace_id = current_setting('app.workspace_id', true)::uuid
  ))
  WITH CHECK (EXISTS (
    SELECT 1 FROM neuro_prompts np
    JOIN neuro_prompt_sets s ON s.id = np.set_id
    JOIN projects p ON p.id = s.project_id
    WHERE np.id = ai_checks.prompt_id
      AND p.workspace_id = current_setting('app.workspace_id', true)::uuid
  ));

CREATE TABLE IF NOT EXISTS neuro_engine_health_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  engine text NOT NULL,
  status text NOT NULL,
  reason text,
  drift_percent numeric(5,2),
  checked_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT neuro_engine_health_history_status_chk CHECK (status IN ('ok', 'drifted', 'paused'))
);
CREATE INDEX IF NOT EXISTS neuro_engine_health_history_engine_idx
  ON neuro_engine_health_history(engine, checked_at DESC);
