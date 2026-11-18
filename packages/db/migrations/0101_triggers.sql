-- Триггеры §5.8. Все функции идемпотентны (CREATE OR REPLACE + DROP TRIGGER IF EXISTS).

-- 1) Удаление evidence → refs помечаются недоступными.
CREATE OR REPLACE FUNCTION trg_evidence_objects_after_delete()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  UPDATE report_evidence_refs
  SET evidence_available = false
  WHERE evidence_sha256 = OLD.sha256 AND evidence_available = true;
  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS evidence_objects_after_delete ON evidence_objects;
CREATE TRIGGER evidence_objects_after_delete
AFTER DELETE ON evidence_objects
FOR EACH ROW EXECUTE FUNCTION trg_evidence_objects_after_delete();

-- Пересчёт reports.evidence_complete по refs.
CREATE OR REPLACE FUNCTION recompute_report_evidence_complete(p_report_id uuid)
RETURNS void
LANGUAGE sql
AS $$
  UPDATE reports
  SET evidence_complete = NOT EXISTS (
    SELECT 1 FROM report_evidence_refs r
    WHERE r.report_id = p_report_id AND r.evidence_available = false
  )
  WHERE id = p_report_id;
$$;

-- 2) Инвалидация evidence в refs → пересчёт отчёта.
CREATE OR REPLACE FUNCTION trg_report_evidence_refs_updated()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM recompute_report_evidence_complete(NEW.report_id);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS report_evidence_refs_updated ON report_evidence_refs;
CREATE TRIGGER report_evidence_refs_updated
AFTER UPDATE OF evidence_available ON report_evidence_refs
FOR EACH ROW
WHEN (NEW.evidence_available = false AND OLD.evidence_available = true)
EXECUTE FUNCTION trg_report_evidence_refs_updated();

-- 3) Добавление refs → пересчёт отчёта.
CREATE OR REPLACE FUNCTION trg_report_evidence_refs_inserted()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM recompute_report_evidence_complete(NEW.report_id);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS report_evidence_refs_inserted ON report_evidence_refs;
CREATE TRIGGER report_evidence_refs_inserted
AFTER INSERT ON report_evidence_refs
FOR EACH ROW EXECUTE FUNCTION trg_report_evidence_refs_inserted();

-- 4) Удаление связи wordstat_results.keyword_id → глобальный кэш с провенансом.
CREATE OR REPLACE FUNCTION trg_wordstat_results_detach()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.origin_project_ref := COALESCE(OLD.origin_project_ref, OLD.project_id);
  NEW.project_id := NULL;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS wordstat_results_detach ON wordstat_results;
CREATE TRIGGER wordstat_results_detach
BEFORE UPDATE OF keyword_id ON wordstat_results
FOR EACH ROW
WHEN (NEW.keyword_id IS NULL AND OLD.keyword_id IS NOT NULL)
EXECUTE FUNCTION trg_wordstat_results_detach();
