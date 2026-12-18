-- Пауза отдельного промпта: исключается из проверок, история ai_checks сохраняется.
ALTER TABLE neuro_prompts ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'active';
ALTER TABLE neuro_prompts DROP CONSTRAINT IF EXISTS neuro_prompts_status_chk;
ALTER TABLE neuro_prompts ADD CONSTRAINT neuro_prompts_status_chk CHECK (status IN ('active', 'paused'));
