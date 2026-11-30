-- Content core: tenant-scoped immutable versions, sources, facts and human gates.

CREATE TABLE content_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  kind text NOT NULL DEFAULT 'article',
  language text NOT NULL DEFAULT 'ru',
  slug text NOT NULL,
  primary_url text,
  owner_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'planned',
  revision integer NOT NULL DEFAULT 0,
  draft_version_id uuid,
  live_version_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT content_items_kind_chk CHECK (kind = 'article'),
  CONSTRAINT content_items_slug_chk CHECK (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'),
  CONSTRAINT content_items_status_chk CHECK (status IN ('planned','reserved','briefed','drafting','draft','fact_check','review','approved','publishing','published','blocked','rejected','failed','archived','rolled_back')),
  CONSTRAINT content_items_revision_chk CHECK (revision >= 0)
);
CREATE UNIQUE INDEX content_items_project_slug_uq ON content_items(project_id, slug);
CREATE INDEX content_items_workspace_project_idx ON content_items(workspace_id, project_id, updated_at);
CREATE INDEX content_items_owner_status_idx ON content_items(owner_id, status);

CREATE TABLE content_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
  item_id uuid NOT NULL REFERENCES content_items(id) ON DELETE RESTRICT,
  version_no integer NOT NULL,
  stage text NOT NULL,
  content jsonb NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  content_hash text NOT NULL,
  schema_version text NOT NULL,
  prompt_version text,
  model text,
  parent_version_id uuid,
  run_id uuid REFERENCES runs(id) ON DELETE SET NULL,
  created_by uuid REFERENCES users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT content_versions_stage_chk CHECK (stage IN ('plan','brief','draft','fact_checked')),
  CONSTRAINT content_versions_no_chk CHECK (version_no >= 1),
  CONSTRAINT content_versions_hash_chk CHECK (content_hash ~ '^[a-f0-9]{64}$')
);
CREATE UNIQUE INDEX content_versions_item_no_uq ON content_versions(item_id, version_no);
CREATE INDEX content_versions_workspace_item_idx ON content_versions(workspace_id, item_id, version_no);
ALTER TABLE content_versions
  ADD CONSTRAINT content_versions_parent_fk FOREIGN KEY (parent_version_id) REFERENCES content_versions(id) ON DELETE RESTRICT;
ALTER TABLE content_items
  ADD CONSTRAINT content_items_draft_version_fk FOREIGN KEY (draft_version_id) REFERENCES content_versions(id) ON DELETE RESTRICT,
  ADD CONSTRAINT content_items_live_version_fk FOREIGN KEY (live_version_id) REFERENCES content_versions(id) ON DELETE RESTRICT;

CREATE OR REPLACE FUNCTION reject_content_version_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'content_versions are immutable';
END;
$$;
CREATE TRIGGER content_versions_immutable
BEFORE UPDATE OR DELETE ON content_versions
FOR EACH ROW EXECUTE FUNCTION reject_content_version_mutation();

CREATE TABLE content_sources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
  item_id uuid NOT NULL REFERENCES content_items(id) ON DELETE RESTRICT,
  external_ref text NOT NULL,
  url text NOT NULL,
  title text NOT NULL,
  excerpt text NOT NULL,
  published_at date,
  checked_at timestamptz,
  verified_at timestamptz,
  verification_status text NOT NULL DEFAULT 'unverified',
  evidence_sha256 text,
  license text,
  failure_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT content_sources_verification_chk CHECK (verification_status IN ('unverified','verified','failed'))
);
CREATE UNIQUE INDEX content_sources_item_ref_uq ON content_sources(item_id, external_ref);
CREATE INDEX content_sources_workspace_item_idx ON content_sources(workspace_id, item_id);

CREATE TABLE content_facts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
  item_id uuid NOT NULL REFERENCES content_items(id) ON DELETE RESTRICT,
  version_id uuid NOT NULL REFERENCES content_versions(id) ON DELETE RESTRICT,
  claim text NOT NULL,
  source_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  status text NOT NULL,
  evidence_refs jsonb NOT NULL DEFAULT '[]'::jsonb,
  detail text,
  verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT content_facts_status_chk CHECK (status IN ('supported','unsupported','unverified','stale'))
);
CREATE UNIQUE INDEX content_facts_version_claim_uq ON content_facts(version_id, claim);
CREATE INDEX content_facts_workspace_item_idx ON content_facts(workspace_id, item_id);

CREATE TABLE content_keyword_claims (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
  version_id uuid NOT NULL REFERENCES content_versions(id) ON DELETE CASCADE,
  phrase text NOT NULL,
  required boolean NOT NULL DEFAULT true,
  present boolean NOT NULL DEFAULT false,
  occurrences integer NOT NULL DEFAULT 0,
  CONSTRAINT content_keyword_claims_occurrences_chk CHECK (occurrences >= 0)
);
CREATE UNIQUE INDEX content_keyword_claims_version_phrase_uq ON content_keyword_claims(version_id, phrase);

CREATE TABLE content_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
  item_id uuid NOT NULL REFERENCES content_items(id) ON DELETE RESTRICT,
  version_id uuid NOT NULL REFERENCES content_versions(id) ON DELETE RESTRICT,
  reviewer_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  decision text NOT NULL,
  comment text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT content_reviews_decision_chk CHECK (decision IN ('approve','reject','request_changes'))
);
CREATE INDEX content_reviews_workspace_item_idx ON content_reviews(workspace_id, item_id, created_at);

CREATE TABLE content_gate_results (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
  item_id uuid NOT NULL REFERENCES content_items(id) ON DELETE RESTRICT,
  version_id uuid NOT NULL REFERENCES content_versions(id) ON DELETE RESTRICT,
  gate_id text NOT NULL,
  status text NOT NULL,
  blocking boolean NOT NULL,
  evaluator_version text NOT NULL,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  evidence_refs jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT content_gate_results_status_chk CHECK (status IN ('pass','fail','warn','skip','error'))
);
CREATE UNIQUE INDEX content_gate_results_version_gate_uq ON content_gate_results(version_id, gate_id);
CREATE INDEX content_gate_results_workspace_item_idx ON content_gate_results(workspace_id, item_id);

DO $$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'content_items','content_versions','content_sources','content_facts',
    'content_keyword_claims','content_reviews','content_gate_results'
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
