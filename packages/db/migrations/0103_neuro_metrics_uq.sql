-- F-T2-19 §13.6: один агрегат на (проект, набор, движок, дата).
-- Повторный расчёт за ту же дату перезаписывает строку, а не плодит копии.
CREATE UNIQUE INDEX IF NOT EXISTS "neuro_metrics_daily_uq"
  ON "neuro_metrics_daily" ("project_id", "set_id", "engine", "date");
