-- Самореферентный FK runs.parent_run_id («Пересчитать», §5.2, §24).
-- Вынесен из Drizzle-схемы: циклическая ссылка требует AnyPgColumn-каста.

ALTER TABLE runs
  ADD CONSTRAINT runs_parent_run_id_fk
  FOREIGN KEY (parent_run_id) REFERENCES runs(id) ON DELETE SET NULL;

-- Инвариант: parent_run_id используется только для replay («Пересчитать»).
-- Ограничение на уровне приложения: parent допускается лишь при replay того же tool/pipeline.
