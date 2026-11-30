-- Durable per-unit settlement fence. Terminal rows written before this marker
-- existed are treated as already settled; active/reclaimed rows keep false so
-- timeout recovery can settle them exactly once under the owning run lock.
-- destructive: true
ALTER TABLE public.jobs
  ADD COLUMN IF NOT EXISTS credits_settled boolean NOT NULL DEFAULT false;

-- Legacy runs released no per-unit reserve, so terminal rows can still hold a
-- daily/run reserve after deployment. Quiesce the database, reconcile each
-- terminal run against its owner's daily reserve and journal every refund before
-- any row can be treated as settled by the new runtime code.
DO $legacy_queue_settlement$
DECLARE
  credit_row RECORD;
  allocation RECORD;
  refunded numeric(12, 4);
BEGIN
  LOCK TABLE public.runs, public.jobs, public.credits, public.credit_ledger IN SHARE ROW EXCLUSIVE MODE;

  PERFORM r.id FROM public.runs r ORDER BY r.id FOR UPDATE OF r;
  PERFORM j.id, j.run_id FROM public.jobs j ORDER BY j.id FOR UPDATE OF j;
  PERFORM user_id, date, reserved FROM public.credits ORDER BY user_id, date FOR UPDATE;

  IF EXISTS (SELECT 1 FROM public.runs r WHERE r.status IN ('queued', 'running', 'paused'))
     OR EXISTS (SELECT 1 FROM public.jobs j WHERE j.status IN ('queued', 'running', 'paused')) THEN
    RAISE EXCEPTION 'Active runs/jobs detected, aborting legacy queue settlement migration';
  END IF;

  FOR credit_row IN SELECT user_id, date AS credit_date, reserved FROM public.credits ORDER BY user_id, date LOOP
    refunded := 0;
    FOR allocation IN
      WITH ordered_runs AS (
        SELECT r.id AS run_id,
               r.initiated_by AS user_id,
               r.credits_reserved AS run_reserved,
               sum(r.credits_reserved) OVER (
                 PARTITION BY r.initiated_by ORDER BY r.id
                 ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
               ) AS cumulative_reserved
        FROM public.runs r
        WHERE r.initiated_by = credit_row.user_id AND r.credits_reserved > 0
          AND r.status IN ('done', 'failed', 'partial', 'cancelled')
          AND COALESCE(r.manifest->>'creditDate', to_char(r.created_at AT TIME ZONE 'Europe/Moscow', 'YYYY-MM-DD')) = to_char(credit_row.credit_date, 'YYYY-MM-DD')
      )
      SELECT run_id, user_id, refund_amount
      FROM (
        SELECT run_id,
               user_id,
               LEAST(run_reserved, GREATEST(0, credit_row.reserved - (cumulative_reserved - run_reserved))) AS refund_amount
        FROM ordered_runs
      ) AS candidates
      WHERE refund_amount > 0
      ORDER BY run_id
    LOOP
      INSERT INTO public.credit_ledger (user_id, run_id, delta, reason)
      VALUES (allocation.user_id, allocation.run_id, allocation.refund_amount, 'refund:legacy_queue_settlement');
      refunded := refunded + allocation.refund_amount;
    END LOOP;

    INSERT INTO public.credit_ledger (user_id, run_id, delta, reason)
    SELECT credit_row.user_id, NULL, GREATEST(0, credit_row.reserved - refunded) AS delta, 'refund:legacy_queue_settlement'
    WHERE credit_row.reserved > refunded;
  END LOOP;

  UPDATE public.credits SET reserved = 0;
  UPDATE public.runs SET credits_reserved = 0;
END;
$legacy_queue_settlement$;

UPDATE public.jobs SET credits_settled = true
WHERE status IN ('done', 'failed', 'dead', 'cancelled');
