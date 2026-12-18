-- Content tenant hardening: relationships must stay inside one workspace and,
-- for version-owned rows, inside the same content item. RLS protects reads;
-- these constraints also reject a cross-tenant parent id supplied by a buggy
-- caller. Existing inconsistent rows make this migration fail closed.

CREATE UNIQUE INDEX IF NOT EXISTS users_workspace_id_id_uq ON users (workspace_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS projects_workspace_id_id_uq ON projects (workspace_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS credentials_workspace_id_id_uq ON credentials (workspace_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS content_items_workspace_id_id_uq ON content_items (workspace_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS content_versions_workspace_id_id_uq ON content_versions (workspace_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS content_versions_workspace_item_id_uq
  ON content_versions (workspace_id, item_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS publication_targets_workspace_id_id_uq
  ON publication_targets (workspace_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS publications_workspace_id_id_uq ON publications (workspace_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS content_schedules_workspace_id_id_uq
  ON content_schedules (workspace_id, id);

ALTER TABLE content_items
  DROP CONSTRAINT IF EXISTS content_items_project_id_fkey,
  DROP CONSTRAINT IF EXISTS content_items_owner_id_fkey,
  DROP CONSTRAINT IF EXISTS content_items_draft_version_fk,
  DROP CONSTRAINT IF EXISTS content_items_live_version_fk,
  ADD CONSTRAINT content_items_project_tenant_fk
    FOREIGN KEY (workspace_id, project_id) REFERENCES projects (workspace_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT content_items_owner_tenant_fk
    FOREIGN KEY (workspace_id, owner_id) REFERENCES users (workspace_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT content_items_draft_version_item_fk
    FOREIGN KEY (workspace_id, id, draft_version_id)
    REFERENCES content_versions (workspace_id, item_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT content_items_live_version_item_fk
    FOREIGN KEY (workspace_id, id, live_version_id)
    REFERENCES content_versions (workspace_id, item_id, id) ON DELETE RESTRICT;

ALTER TABLE content_versions
  DROP CONSTRAINT IF EXISTS content_versions_item_id_fkey,
  DROP CONSTRAINT IF EXISTS content_versions_created_by_fkey,
  DROP CONSTRAINT IF EXISTS content_versions_parent_fk,
  ADD CONSTRAINT content_versions_item_tenant_fk
    FOREIGN KEY (workspace_id, item_id) REFERENCES content_items (workspace_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT content_versions_creator_tenant_fk
    FOREIGN KEY (workspace_id, created_by) REFERENCES users (workspace_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT content_versions_parent_item_fk
    FOREIGN KEY (workspace_id, item_id, parent_version_id)
    REFERENCES content_versions (workspace_id, item_id, id) ON DELETE RESTRICT;

ALTER TABLE content_sources
  DROP CONSTRAINT IF EXISTS content_sources_item_id_fkey,
  ADD CONSTRAINT content_sources_item_tenant_fk
    FOREIGN KEY (workspace_id, item_id) REFERENCES content_items (workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE content_facts
  DROP CONSTRAINT IF EXISTS content_facts_item_id_fkey,
  DROP CONSTRAINT IF EXISTS content_facts_version_id_fkey,
  ADD CONSTRAINT content_facts_item_tenant_fk
    FOREIGN KEY (workspace_id, item_id) REFERENCES content_items (workspace_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT content_facts_version_item_fk
    FOREIGN KEY (workspace_id, item_id, version_id)
    REFERENCES content_versions (workspace_id, item_id, id) ON DELETE RESTRICT;

ALTER TABLE content_reviews
  DROP CONSTRAINT IF EXISTS content_reviews_item_id_fkey,
  DROP CONSTRAINT IF EXISTS content_reviews_version_id_fkey,
  DROP CONSTRAINT IF EXISTS content_reviews_reviewer_id_fkey,
  ADD CONSTRAINT content_reviews_item_tenant_fk
    FOREIGN KEY (workspace_id, item_id) REFERENCES content_items (workspace_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT content_reviews_version_item_fk
    FOREIGN KEY (workspace_id, item_id, version_id)
    REFERENCES content_versions (workspace_id, item_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT content_reviews_reviewer_tenant_fk
    FOREIGN KEY (workspace_id, reviewer_id) REFERENCES users (workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE content_gate_results
  DROP CONSTRAINT IF EXISTS content_gate_results_item_id_fkey,
  DROP CONSTRAINT IF EXISTS content_gate_results_version_id_fkey,
  ADD CONSTRAINT content_gate_results_item_tenant_fk
    FOREIGN KEY (workspace_id, item_id) REFERENCES content_items (workspace_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT content_gate_results_version_item_fk
    FOREIGN KEY (workspace_id, item_id, version_id)
    REFERENCES content_versions (workspace_id, item_id, id) ON DELETE RESTRICT;

ALTER TABLE publication_targets
  DROP CONSTRAINT IF EXISTS publication_targets_project_id_fkey,
  DROP CONSTRAINT IF EXISTS publication_targets_credential_id_fkey,
  ADD CONSTRAINT publication_targets_project_tenant_fk
    FOREIGN KEY (workspace_id, project_id) REFERENCES projects (workspace_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT publication_targets_credential_tenant_fk
    FOREIGN KEY (workspace_id, credential_id) REFERENCES credentials (workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE publications
  DROP CONSTRAINT IF EXISTS publications_item_id_fkey,
  DROP CONSTRAINT IF EXISTS publications_target_id_fkey,
  DROP CONSTRAINT IF EXISTS publications_version_id_fkey,
  DROP CONSTRAINT IF EXISTS publications_requested_by_fkey,
  ADD CONSTRAINT publications_item_tenant_fk
    FOREIGN KEY (workspace_id, item_id) REFERENCES content_items (workspace_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT publications_target_tenant_fk
    FOREIGN KEY (workspace_id, target_id) REFERENCES publication_targets (workspace_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT publications_version_item_fk
    FOREIGN KEY (workspace_id, item_id, version_id)
    REFERENCES content_versions (workspace_id, item_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT publications_requester_tenant_fk
    FOREIGN KEY (workspace_id, requested_by) REFERENCES users (workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE publication_attempts
  DROP CONSTRAINT IF EXISTS publication_attempts_publication_id_fkey,
  ADD CONSTRAINT publication_attempts_publication_tenant_fk
    FOREIGN KEY (workspace_id, publication_id) REFERENCES publications (workspace_id, id) ON DELETE CASCADE;

ALTER TABLE content_assets
  DROP CONSTRAINT IF EXISTS content_assets_item_id_fkey,
  DROP CONSTRAINT IF EXISTS content_assets_version_id_fkey,
  ADD CONSTRAINT content_assets_item_tenant_fk
    FOREIGN KEY (workspace_id, item_id) REFERENCES content_items (workspace_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT content_assets_version_item_fk
    FOREIGN KEY (workspace_id, item_id, version_id)
    REFERENCES content_versions (workspace_id, item_id, id) ON DELETE RESTRICT;

ALTER TABLE content_schedules
  DROP CONSTRAINT IF EXISTS content_schedules_project_id_fkey,
  DROP CONSTRAINT IF EXISTS content_schedules_item_id_fkey,
  DROP CONSTRAINT IF EXISTS content_schedules_created_by_fkey,
  ADD CONSTRAINT content_schedules_project_tenant_fk
    FOREIGN KEY (workspace_id, project_id) REFERENCES projects (workspace_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT content_schedules_item_tenant_fk
    FOREIGN KEY (workspace_id, item_id) REFERENCES content_items (workspace_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT content_schedules_creator_tenant_fk
    FOREIGN KEY (workspace_id, created_by) REFERENCES users (workspace_id, id) ON DELETE RESTRICT;

ALTER TABLE schedule_occurrences
  DROP CONSTRAINT IF EXISTS schedule_occurrences_schedule_id_fkey,
  ADD CONSTRAINT schedule_occurrences_schedule_tenant_fk
    FOREIGN KEY (workspace_id, schedule_id) REFERENCES content_schedules (workspace_id, id) ON DELETE CASCADE;

ALTER TABLE strategy_recommendations
  DROP CONSTRAINT IF EXISTS strategy_recommendations_project_id_fkey,
  DROP CONSTRAINT IF EXISTS strategy_recommendations_item_id_fkey,
  ADD CONSTRAINT strategy_recommendations_project_tenant_fk
    FOREIGN KEY (workspace_id, project_id) REFERENCES projects (workspace_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT strategy_recommendations_item_tenant_fk
    FOREIGN KEY (workspace_id, item_id) REFERENCES content_items (workspace_id, id) ON DELETE SET NULL;

ALTER TABLE content_refresh_events
  DROP CONSTRAINT IF EXISTS content_refresh_events_item_id_fkey,
  DROP CONSTRAINT IF EXISTS content_refresh_events_from_version_id_fkey,
  DROP CONSTRAINT IF EXISTS content_refresh_events_to_version_id_fkey,
  ADD CONSTRAINT content_refresh_events_item_tenant_fk
    FOREIGN KEY (workspace_id, item_id) REFERENCES content_items (workspace_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT content_refresh_events_from_version_item_fk
    FOREIGN KEY (workspace_id, item_id, from_version_id)
    REFERENCES content_versions (workspace_id, item_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT content_refresh_events_to_version_item_fk
    FOREIGN KEY (workspace_id, item_id, to_version_id)
    REFERENCES content_versions (workspace_id, item_id, id) ON DELETE RESTRICT;

-- Keyword claims carry their own workspace_id. Keep the direct tenant policy and
-- additionally require the owning version to belong to the same workspace; an
-- inherited-only policy would allow a caller to attach a row to another tenant's
-- version while that version is visible in the caller's context.
ALTER TABLE content_keyword_claims
  DROP CONSTRAINT IF EXISTS content_keyword_claims_version_id_fkey,
  ADD CONSTRAINT content_keyword_claims_version_tenant_fk
    FOREIGN KEY (workspace_id, version_id)
    REFERENCES content_versions (workspace_id, id) ON DELETE CASCADE;
ALTER TABLE content_keyword_claims ENABLE ROW LEVEL SECURITY;
ALTER TABLE content_keyword_claims FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS content_keyword_claims_workspace_rls ON content_keyword_claims;
CREATE POLICY content_keyword_claims_workspace_rls ON content_keyword_claims FOR ALL
USING (workspace_id = current_setting('app.workspace_id', true)::uuid)
WITH CHECK (workspace_id = current_setting('app.workspace_id', true)::uuid);

-- runs has no workspace_id; its tenant is the project owner workspace, or the
-- initiating user for service runs. The ordinary FK still guarantees existence.
CREATE OR REPLACE FUNCTION assert_content_run_tenant() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.run_id IS NOT NULL AND NOT EXISTS (
    SELECT 1
    FROM runs r
    LEFT JOIN projects p ON p.id = r.project_id
    LEFT JOIN users u ON u.id = r.initiated_by
    WHERE r.id = NEW.run_id
      AND COALESCE(p.workspace_id, u.workspace_id) = NEW.workspace_id
  ) THEN
    RAISE EXCEPTION 'content run belongs to another workspace';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS content_versions_run_tenant ON content_versions;
CREATE TRIGGER content_versions_run_tenant
BEFORE INSERT OR UPDATE OF run_id ON content_versions
FOR EACH ROW EXECUTE FUNCTION assert_content_run_tenant();

DROP TRIGGER IF EXISTS schedule_occurrences_run_tenant ON schedule_occurrences;
CREATE TRIGGER schedule_occurrences_run_tenant
BEFORE INSERT OR UPDATE OF run_id ON schedule_occurrences
FOR EACH ROW EXECUTE FUNCTION assert_content_run_tenant();
