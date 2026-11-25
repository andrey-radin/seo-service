-- F-T3-02 / EXT-05: векторные эмбеддинги данных проекта (pgvector 0.8.6).
-- Расширение ставится один раз суперпользователем; CREATE IF NOT EXISTS идемпотентен.
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS embedding_vectors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  doc_ref text NOT NULL,
  kind text NOT NULL,
  title text NOT NULL,
  content_hash text NOT NULL,
  model text NOT NULL,
  embedding vector(256) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS embedding_vectors_project_ref_uq
  ON embedding_vectors (project_id, doc_ref);
CREATE INDEX IF NOT EXISTS embedding_vectors_project_idx ON embedding_vectors (project_id);
CREATE INDEX IF NOT EXISTS embedding_vectors_model_idx ON embedding_vectors (model);

-- Косинусный поиск: HNSW, ce cosine distance (<=>).
CREATE INDEX IF NOT EXISTS embedding_vectors_hnsw_idx
  ON embedding_vectors USING hnsw (embedding vector_cosine_ops);
