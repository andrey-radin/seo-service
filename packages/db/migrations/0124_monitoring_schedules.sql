-- Reuse the durable schedule/occurrence tables for recurring SEO monitoring.
ALTER TABLE public.content_schedules
  DROP CONSTRAINT IF EXISTS content_schedules_kind_chk;

ALTER TABLE public.content_schedules
  ADD CONSTRAINT content_schedules_kind_chk
  CHECK (kind IN ('content_produce','content_release','monitoring','neuro_monitoring'));
