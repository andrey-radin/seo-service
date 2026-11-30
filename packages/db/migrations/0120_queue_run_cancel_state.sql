-- Persist cancellation under the run lock so claim and materialization see it.
ALTER TABLE public.runs ADD COLUMN IF NOT EXISTS cancel_requested boolean NOT NULL DEFAULT false;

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
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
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

  RETURN QUERY
  WITH candidate_runs AS (
    SELECT r.id
    FROM public.runs r
    WHERE r.status IN ('queued', 'running')
      AND NOT r.cancel_requested
      AND EXISTS (
        SELECT 1 FROM public.jobs j
        WHERE j.run_id = r.id AND j.status = 'queued' AND j.lane = p_lane
          AND j.available_at <= now() AND j.attempts < j.max_attempts
      )
    ORDER BY r.created_at, r.id
    FOR UPDATE OF r SKIP LOCKED
    LIMIT p_limit
  ), candidate_jobs AS (
    SELECT j.id
    FROM public.jobs j
    JOIN candidate_runs cr ON cr.id = j.run_id
    WHERE j.status = 'queued' AND j.lane = p_lane
      AND j.available_at <= now() AND j.attempts < j.max_attempts
      AND (j.depends_on IS NULL OR NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements_text(j.depends_on) AS dep(id)
        LEFT JOIN public.jobs d ON d.id = dep.id::uuid
        WHERE d.id IS NULL OR d.status <> 'done'
      ))
    ORDER BY j.created_at, j.id
    FOR UPDATE OF j SKIP LOCKED
    LIMIT p_limit
  ), claimed AS (
    UPDATE public.jobs j
    SET status = 'running', locked_by = p_worker_id, locked_at = now(),
        heartbeat_at = now(), attempts = j.attempts + 1, updated_at = now()
    FROM candidate_jobs c
    WHERE j.id = c.id
    RETURNING j.id, j.run_id, j.kind, j.payload, j.lane, j.method,
              j.unit_index, j.attempts, j.max_attempts, j.cost_estimate, j.created_at
  ), running_runs AS (
    UPDATE public.runs r
    SET status = 'running', started_at = COALESCE(r.started_at, now())
    FROM claimed c
    WHERE r.id = c.run_id AND r.status IN ('queued', 'running') AND NOT r.cancel_requested
    RETURNING r.id
  )
  SELECT c.id, c.run_id, c.kind, c.payload, c.lane, c.method,
         c.unit_index, c.attempts, c.max_attempts, c.cost_estimate
  FROM claimed c ORDER BY c.created_at, c.id;
END;
$broker_fn$;

ALTER FUNCTION public.broker_claim_jobs(text, text, integer) OWNER TO seo_rls_helper;
REVOKE ALL ON FUNCTION public.broker_claim_jobs(text, text, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.broker_claim_jobs(text, text, integer) FROM seo_migrator;
GRANT EXECUTE ON FUNCTION public.broker_claim_jobs(text, text, integer) TO seo;

-- Worker heartbeats are cross-workspace and cannot directly read FORCE-RLS runs.
CREATE OR REPLACE FUNCTION public.broker_is_job_cancel_requested(p_job_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $cancel_fn$
  SELECT COALESCE((
    SELECT j.cancel_requested OR r.cancel_requested
    FROM public.jobs j JOIN public.runs r ON r.id = j.run_id
    WHERE j.id = p_job_id
  ), false);
$cancel_fn$;

ALTER FUNCTION public.broker_is_job_cancel_requested(uuid) OWNER TO seo_rls_helper;
REVOKE ALL ON FUNCTION public.broker_is_job_cancel_requested(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.broker_is_job_cancel_requested(uuid) FROM seo_migrator;
GRANT EXECUTE ON FUNCTION public.broker_is_job_cancel_requested(uuid) TO seo;
