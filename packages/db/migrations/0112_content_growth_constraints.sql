-- Publication operations are immutable facts: one publish/rollback per exact
-- version and target. Retries reuse the existing row instead of inserting a
-- second publication with a new idempotency key.
CREATE UNIQUE INDEX IF NOT EXISTS publications_version_target_operation_uq
  ON publications (version_id, target_id, operation);

-- Recommendations are evidence snapshots, not evergreen instructions.
ALTER TABLE strategy_recommendations
  ADD COLUMN IF NOT EXISTS expires_at timestamptz;

CREATE INDEX IF NOT EXISTS strategy_recommendations_expiry_idx
  ON strategy_recommendations (workspace_id, project_id, status, expires_at);
