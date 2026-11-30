-- Backfill the content-release notification defaults for workspaces created
-- before these rules existed. Existing user choices remain untouched.

DO $$
DECLARE
  v_workspace_id uuid;
BEGIN
  FOR v_workspace_id IN SELECT id FROM workspaces LOOP
    PERFORM set_config('app.workspace_id', v_workspace_id::text, true);
    INSERT INTO notification_rules (
      workspace_id,
      kind,
      dedup_window_minutes,
      severity,
      action_required,
      enabled
    ) VALUES
      (v_workspace_id, 'content.published', 0, 'info', false, true),
      (v_workspace_id, 'content.rolled_back', 0, 'warning', false, true),
      (v_workspace_id, 'content.publication_failed', 0, 'critical', true, true)
    ON CONFLICT (workspace_id, kind) DO NOTHING;
  END LOOP;
END;
$$;
