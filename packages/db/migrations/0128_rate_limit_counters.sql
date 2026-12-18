-- Общий fixed-window счётчик лимитов для нескольких web-инстансов.
-- Глобальные служебные данные без tenant-принадлежности: RLS не нужна.
-- Ключ пишет приложение: sha256-префикс, без секретов и PII.

CREATE TABLE IF NOT EXISTS rate_limit_counters (
  key text PRIMARY KEY,
  window_start timestamptz NOT NULL,
  count integer NOT NULL DEFAULT 0,
  expires_at timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS rate_limit_counters_expires_idx
  ON rate_limit_counters(expires_at);
