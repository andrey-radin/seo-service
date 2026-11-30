-- Fully qualify CTE columns against the RETURNS TABLE output variables.
-- 0122 fixed the final projection, but SELECT id FROM candidate_runs remained
-- ambiguous with the PL/pgSQL output parameter named id.
--
-- Apply as the deployment admin because the routine is owned by seo_rls_helper.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = current_user AND rolsuper) THEN
    RAISE EXCEPTION 'Apply 0123 once as postgres/superuser deployment admin';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'seo_rls_helper'
    AND NOT rolcanlogin AND rolbypassrls AND NOT rolsuper AND NOT rolcreatedb
    AND NOT rolcreaterole AND NOT rolreplication AND NOT rolinherit) THEN
    RAISE EXCEPTION 'Apply 0115 before replacing the queue reclaim broker';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.broker_reclaim_jobs(
  p_stale_minutes integer,
  p_lane text
)
RETURNS TABLE (id uuid, run_id uuid, died boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $reclaim_fn$
BEGIN
  IF p_stale_minutes IS NULL OR p_stale_minutes < 0 THEN
    RAISE EXCEPTION 'Stale minutes must be non-negative';
  END IF;
  IF p_lane IS NOT NULL AND p_lane NOT IN ('service', 'browser') THEN
    RAISE EXCEPTION 'Invalid queue lane';
  END IF;

  RETURN QUERY
  WITH candidate_runs AS (
    SELECT r.id
    FROM public.runs r
    WHERE EXISTS (
      SELECT 1
      FROM public.jobs j
      WHERE j.run_id = r.id
        AND (
          (j.status = 'running'
            AND j.heartbeat_at < now() - (p_stale_minutes || ' minutes')::interval
            AND (p_lane IS NULL OR j.lane = p_lane))
          OR (j.status = 'dead' AND NOT j.credits_settled
            AND (p_lane IS NULL OR j.lane = p_lane))
        )
    )
    ORDER BY r.created_at, r.id
    FOR UPDATE OF r SKIP LOCKED
  ), reclaimed AS (
    UPDATE public.jobs j
    SET status = CASE WHEN j.attempts >= j.max_attempts THEN 'dead' ELSE 'queued' END,
        locked_by = NULL,
        locked_at = NULL,
        heartbeat_at = NULL,
        error_class = CASE WHEN j.attempts >= j.max_attempts THEN 'timeout' ELSE j.error_class END,
        last_error = CASE WHEN j.attempts >= j.max_attempts THEN 'Превышено время ожидания' ELSE j.last_error END,
        updated_at = now()
    FROM public.runs r
    WHERE r.id = j.run_id
      AND r.id IN (SELECT candidate_runs.id FROM candidate_runs)
      AND j.status = 'running'
      AND j.heartbeat_at < now() - (p_stale_minutes || ' minutes')::interval
      AND (p_lane IS NULL OR j.lane = p_lane)
    RETURNING j.id, j.run_id, (j.status = 'dead') AS died, j.created_at
  ), recovery AS (
    SELECT reclaimed.id, reclaimed.run_id, reclaimed.died, reclaimed.created_at, 0 AS source_order
    FROM reclaimed
    UNION ALL
    SELECT j.id,
           j.run_id,
           true AS died,
           j.created_at,
           1 AS source_order
    FROM public.jobs j
    JOIN candidate_runs cr ON cr.id = j.run_id
    WHERE j.status = 'dead'
      AND NOT j.credits_settled
      AND (p_lane IS NULL OR j.lane = p_lane)
      AND NOT EXISTS (SELECT 1 FROM reclaimed WHERE reclaimed.id = j.id)
  )
  SELECT recovery.id, recovery.run_id, recovery.died
  FROM recovery
  ORDER BY recovery.created_at, recovery.id, recovery.source_order;
END;
$reclaim_fn$;

REVOKE ALL ON FUNCTION public.broker_reclaim_jobs(integer, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.broker_reclaim_jobs(integer, text) FROM seo_migrator;
GRANT EXECUTE ON FUNCTION public.broker_reclaim_jobs(integer, text) TO seo;
