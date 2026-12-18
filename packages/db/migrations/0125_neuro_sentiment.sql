-- Спека neuro-sentiment: тональность и aspect-анализ упоминаний бренда
-- в ответах ИИ. sentiment/aspects — только для ok-ответов с упоминанием
-- бренда; NULL — не оценивалось (не выдумываем).

ALTER TABLE "ai_checks" ADD COLUMN IF NOT EXISTS "sentiment" text;
ALTER TABLE "ai_checks" ADD COLUMN IF NOT EXISTS "sentiment_score" numeric(4, 2);
ALTER TABLE "ai_checks" ADD COLUMN IF NOT EXISTS "sentiment_aspects" jsonb NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE "ai_checks" DROP CONSTRAINT IF EXISTS "ai_checks_sentiment_chk";
ALTER TABLE "ai_checks" ADD CONSTRAINT "ai_checks_sentiment_chk"
  CHECK ("sentiment" IS NULL OR "sentiment" IN ('positive','negative','neutral','mixed'));
