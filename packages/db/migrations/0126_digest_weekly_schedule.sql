-- Спека weekly-digest: schedule kind для еженедельного дайджеста проекта.
ALTER TABLE content_schedules
  DROP CONSTRAINT IF EXISTS content_schedules_kind_chk;
ALTER TABLE content_schedules
  ADD CONSTRAINT content_schedules_kind_chk
  CHECK (kind IN ('content_produce','content_release','monitoring','neuro_monitoring','digest_weekly'));
