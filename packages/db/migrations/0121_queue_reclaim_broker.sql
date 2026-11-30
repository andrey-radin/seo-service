-- Cross-workspace stale recovery is queue broker state. Keep it inside one
-- narrow SECURITY DEFINER function owned by the existing NOLOGIN BYPASSRLS
-- helper; the runtime role stays NOBYPASSRLS and receives no row_security=off.
--
-- Apply once as the deployment admin after 0118/0120. seo_migrator owns the
-- tables/schema and cannot transfer routine ownership to seo_rls_helper.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = current_user AND rolsuper) THEN
    RAISE EXCEPTION 'Apply 0121 once as postgres/superuser deployment admin';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'seo_rls_helper'
    AND NOT rolcanlogin AND rolbypassrls AND NOT rolsuper AND NOT rolcreatedb
    AND NOT rolcreaterole AND NOT rolreplication AND NOT rolinherit) THEN
    RAISE EXCEPTION 'Apply 0115 before creating the queue reclaim broker';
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
      AND r.id IN (SELECT id FROM candidate_runs)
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
  SELECT id, run_id, died
  FROM recovery
  ORDER BY created_at, id, source_order;
END;
$reclaim_fn$;

ALTER FUNCTION public.broker_reclaim_jobs(integer, text) OWNER TO seo_rls_helper;
REVOKE ALL ON FUNCTION public.broker_reclaim_jobs(integer, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.broker_reclaim_jobs(integer, text) FROM seo_migrator;
GRANT EXECUTE ON FUNCTION public.broker_reclaim_jobs(integer, text) TO seo;
