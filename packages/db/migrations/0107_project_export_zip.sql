-- F-T1-20: экспорт проекта отдаётся zip-архивом.
ALTER TABLE reports DROP CONSTRAINT IF EXISTS reports_format_chk;
ALTER TABLE reports ADD CONSTRAINT reports_format_chk
  CHECK (format IN ('docx', 'xlsx', 'csv', 'pdf', 'zip'));
