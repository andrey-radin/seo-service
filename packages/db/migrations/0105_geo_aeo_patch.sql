-- Патч v3.8.1 §7.1/§1/§2/§4: 10 движков нейро, вариации промптов,
-- качество цитирования, статусы парсеров (canary).

-- 1) CHECK-констрейнты движков: +alisa, gemini, claude, gigachat.
ALTER TABLE "ai_checks" DROP CONSTRAINT IF EXISTS "ai_checks_engine_chk";
ALTER TABLE "ai_checks" ADD CONSTRAINT "ai_checks_engine_chk"
  CHECK ("engine" IN ('yandex','alisa','google','gemini','chatgpt','claude','perplexity','deepseek','qwen','gigachat'));

ALTER TABLE "neuro_metrics_daily" DROP CONSTRAINT IF EXISTS "neuro_metrics_engine_chk";
ALTER TABLE "neuro_metrics_daily" ADD CONSTRAINT "neuro_metrics_engine_chk"
  CHECK ("engine" IN ('yandex','alisa','google','gemini','chatgpt','claude','perplexity','deepseek','qwen','gigachat'));

-- 2) §1: интент-кластеризация промптов. text остаётся главной вариацией
-- (обратная совместимость); variations — дополнительные формулировки.
ALTER TABLE "neuro_prompts" ADD COLUMN IF NOT EXISTS "intent_name" text;
ALTER TABLE "neuro_prompts" ADD COLUMN IF NOT EXISTS "variations" jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE "neuro_prompts" ADD CONSTRAINT "neuro_prompts_variations_chk"
  CHECK (jsonb_typeof("variations") = 'array');

-- 3) §2: качество цитирования в ai_checks.
ALTER TABLE "ai_checks" ADD COLUMN IF NOT EXISTS "citation_quality" text NOT NULL DEFAULT 'unknown';
ALTER TABLE "ai_checks" DROP CONSTRAINT IF EXISTS "ai_checks_citation_quality_chk";
ALTER TABLE "ai_checks" ADD CONSTRAINT "ai_checks_citation_quality_chk"
  CHECK ("citation_quality" IN ('primary_source','listed_among_others','passing_mention','negative','unknown'));

-- 4) §2: метрика intent_mention_rate в дневных агрегатах.
ALTER TABLE "neuro_metrics_daily" ADD COLUMN IF NOT EXISTS "intent_mention_rate" numeric(5, 4);
ALTER TABLE "neuro_metrics_daily" ADD COLUMN IF NOT EXISTS "citation_quality_counts" jsonb NOT NULL DEFAULT '{}'::jsonb;

-- 5) §4: статусы health парсеров движков (canary drift).
CREATE TABLE IF NOT EXISTS "neuro_engine_health" (
  "engine" text PRIMARY KEY,
  "status" text NOT NULL DEFAULT 'ok',
  "reason" text,
  "drift_percent" numeric(5, 2),
  "last_canary_at" timestamptz,
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "neuro_engine_health_status_chk"
    CHECK ("status" IN ('ok', 'drifted', 'paused'))
);

-- 6) §3: счётчик проверок на интент для cold-start уже выводится из ai_checks;
-- отдельное поле не нужно (COUNT по prompt_id), индекс для скорости:
CREATE INDEX IF NOT EXISTS "ai_checks_prompt_id_idx" ON "ai_checks" ("prompt_id", "status");
