-- Persist the exact rendered release input before any external GitHub call.
ALTER TABLE publications
  ADD COLUMN release_artifact jsonb;
