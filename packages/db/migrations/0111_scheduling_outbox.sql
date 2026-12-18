-- Durable content schedules and transactional notification outbox.

CREATE TABLE content_schedules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  item_id uuid REFERENCES content_items(id) ON DELETE RESTRICT,
  kind text NOT NULL,
  payload jsonb NOT NULL,
  cron text NOT NULL,
  timezone text NOT NULL DEFAULT 'UTC',
  status text NOT NULL DEFAULT 'active',
  next_run_at timestamptz NOT NULL,
  last_run_at timestamptz,
  created_by uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT content_schedules_kind_chk CHECK (kind IN ('content_produce','content_release')),
  CONSTRAINT content_schedules_status_chk CHECK (status IN ('active','paused','disabled'))
);
CREATE INDEX content_schedules_due_idx ON content_schedules(status, next_run_at);

CREATE TABLE schedule_occurrences (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
  schedule_id uuid NOT NULL REFERENCES content_schedules(id) ON DELETE CASCADE,
  scheduled_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'planned',
  run_id uuid REFERENCES runs(id) ON DELETE SET NULL,
  idempotency_key text NOT NULL,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT schedule_occurrences_status_chk CHECK (status IN ('planned','enqueued','done','failed'))
);
CREATE UNIQUE INDEX schedule_occurrences_idempotency_uq ON schedule_occurrences(schedule_id, idempotency_key);
CREATE INDEX schedule_occurrences_due_idx ON schedule_occurrences(status, scheduled_at);

CREATE TABLE notification_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
  event_type text NOT NULL,
  aggregate_type text NOT NULL,
  aggregate_id uuid NOT NULL,
  dedupe_key text NOT NULL,
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  attempts integer NOT NULL DEFAULT 0,
  available_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT notification_outbox_status_chk CHECK (status IN ('pending','processing','sent','failed'))
);
CREATE UNIQUE INDEX notification_outbox_dedupe_uq ON notification_outbox(workspace_id, dedupe_key);
CREATE INDEX notification_outbox_due_idx ON notification_outbox(status, available_at);

CREATE TABLE strategy_recommendations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  item_id uuid REFERENCES content_items(id) ON DELETE SET NULL,
  type text NOT NULL,
  priority integer NOT NULL DEFAULT 2,
  title text NOT NULL,
  rationale text NOT NULL,
  evidence_refs jsonb NOT NULL DEFAULT '[]'::jsonb,
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'open',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT strategy_recommendations_priority_chk CHECK (priority BETWEEN 1 AND 3),
  CONSTRAINT strategy_recommendations_status_chk CHECK (status IN ('open','accepted','dismissed','done'))
);
CREATE INDEX strategy_recommendations_workspace_project_idx ON strategy_recommendations(workspace_id, project_id, status);

CREATE TABLE content_refresh_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
  item_id uuid NOT NULL REFERENCES content_items(id) ON DELETE RESTRICT,
  from_version_id uuid REFERENCES content_versions(id) ON DELETE RESTRICT,
  to_version_id uuid REFERENCES content_versions(id) ON DELETE RESTRICT,
  reason text NOT NULL,
  trigger text NOT NULL DEFAULT 'manual',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT content_refresh_events_trigger_chk CHECK (trigger IN ('manual','decay','cannibalization','broken_facts','schedule'))
);
CREATE INDEX content_refresh_events_workspace_item_idx ON content_refresh_events(workspace_id, item_id, created_at);

DO $$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'content_schedules','schedule_occurrences','notification_outbox',
    'strategy_recommendations','content_refresh_events'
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
