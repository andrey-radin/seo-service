ALTER TABLE "api_keys" ADD COLUMN "user_id" uuid;--> statement-breakpoint
ALTER TABLE "api_keys" ADD COLUMN "prefix" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "api_keys" ADD COLUMN "last_used_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "api_keys_workspace_idx" ON "api_keys" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "api_keys_user_idx" ON "api_keys" USING btree ("user_id");--> statement-breakpoint
-- Индекс neuro_metrics_daily_uq уже создаётся в 0103 (кастомная миграция,
-- отсутствовавшая в snapshot). Повторный CREATE сломал бы свежую БД и стенд.
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_rate_limit_chk" CHECK ("api_keys"."rate_limit" >= 1 AND "api_keys"."rate_limit" <= 600);