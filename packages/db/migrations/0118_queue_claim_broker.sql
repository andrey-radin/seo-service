-- Cross-workspace queue claiming is the only runtime operation that must see
-- every tenant's runs. Keep that capability inside one narrow SECURITY DEFINER
-- broker owned by the existing NOLOGIN BYPASSRLS helper. The runtime role stays
-- NOBYPASSRLS and never receives row_security=off.
--
-- Apply once as the deployment admin. seo_migrator owns the tables/schema and
-- cannot transfer routine ownership to seo_rls_helper.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = current_user AND rolsuper) THEN
    RAISE EXCEPTION 'Apply 0118 once as postgres/superuser deployment admin';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'seo_rls_helper'
    AND NOT rolcanlogin AND rolbypassrls AND NOT rolsuper AND NOT rolcreatedb
    AND NOT rolcreaterole AND NOT rolreplication AND NOT rolinherit) THEN
    RAISE EXCEPTION 'Apply 0115 before creating the queue claim broker';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.broker_claim_jobs(
  p_lane text,
  p_worker_id text,
  p_limit integer
)
RETURNS TABLE (
  id uuid,
  run_id uuid,
  kind text,
  payload jsonb,
  lane text,
  method text,
  unit_index integer,
  attempts integer,
  max_attempts integer,
  cost_estimate numeric
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $broker_fn$
BEGIN
  IF p_lane IS NULL OR p_lane NOT IN ('service', 'browser') THEN
    RAISE EXCEPTION 'Invalid queue lane';
  END IF;
  IF p_worker_id IS NULL OR length(p_worker_id) = 0 OR length(p_worker_id) > 200 THEN
    RAISE EXCEPTION 'Invalid worker id';
  END IF;
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 1000 THEN
    RAISE EXCEPTION 'Queue claim limit must be between 1 and 1000';
  END IF;

  -- Lock candidate runs first, then their jobs. This is the same order used by
  -- tenant mutations (run -> jobs -> credits) and avoids claim/finalize races.
  RETURN QUERY
  WITH candidate_runs AS (
    SELECT r.id
    FROM public.runs r
    WHERE r.status IN ('queued', 'running')
      AND EXISTS (
        SELECT 1
        FROM public.jobs j
        WHERE j.run_id = r.id
          AND j.status = 'queued'
          AND j.lane = p_lane
          AND j.available_at <= now()
          AND j.attempts < j.max_attempts
      )
    ORDER BY r.created_at, r.id
    FOR UPDATE OF r SKIP LOCKED
    LIMIT p_limit
  ),
  candidate_jobs AS (
    SELECT j.id
    FROM public.jobs j
    JOIN candidate_runs cr ON cr.id = j.run_id
    WHERE j.status = 'queued'
      AND j.lane = p_lane
      AND j.available_at <= now()
      AND j.attempts < j.max_attempts
      AND (
        j.depends_on IS NULL
        OR NOT EXISTS (
          SELECT 1
          FROM jsonb_array_elements_text(j.depends_on) AS dep(id)
          LEFT JOIN public.jobs d ON d.id = dep.id::uuid
          WHERE d.id IS NULL OR d.status <> 'done'
        )
      )
    ORDER BY j.created_at, j.id
    FOR UPDATE OF j SKIP LOCKED
    LIMIT p_limit
  ),
  claimed AS (
    UPDATE public.jobs j
    SET status = 'running',
        locked_by = p_worker_id,
        locked_at = now(),
        heartbeat_at = now(),
        attempts = j.attempts + 1,
        updated_at = now()
    FROM candidate_jobs c
    WHERE j.id = c.id
    RETURNING j.id, j.run_id, j.kind, j.payload, j.lane, j.method,
              j.unit_index, j.attempts, j.max_attempts, j.cost_estimate,
              j.created_at
  ),
  running_runs AS (
    UPDATE public.runs r
    SET status = 'running',
        started_at = COALESCE(r.started_at, now())
    FROM claimed c
    WHERE r.id = c.run_id
      AND r.status IN ('queued', 'running')
    RETURNING r.id
  )
  SELECT c.id, c.run_id, c.kind, c.payload, c.lane, c.method,
         c.unit_index, c.attempts, c.max_attempts, c.cost_estimate
  FROM claimed c
  ORDER BY c.created_at, c.id;
END;
$broker_fn$;

ALTER FUNCTION public.broker_claim_jobs(text, text, integer) OWNER TO seo_rls_helper;
REVOKE ALL ON FUNCTION public.broker_claim_jobs(text, text, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.broker_claim_jobs(text, text, integer) FROM seo_migrator;
GRANT EXECUTE ON FUNCTION public.broker_claim_jobs(text, text, integer) TO seo;

-- BYPASSRLS bypasses policies, not ACLs. The helper needs only these two
-- additional table privileges; all other helper tables remain read-only.
GRANT SELECT, UPDATE ON public.jobs, public.runs TO seo_rls_helper;
