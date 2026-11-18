CREATE TABLE "acceptances" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"version" text NOT NULL,
	"accepted_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "api_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"hashed" text NOT NULL,
	"scopes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"disabled" boolean DEFAULT false NOT NULL,
	"rate_limit" integer DEFAULT 60 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "audit_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid,
	"action" text NOT NULL,
	"target" text NOT NULL,
	"ip" text,
	"meta" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "auth_accounts" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"account_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"access_token" text,
	"refresh_token" text,
	"id_token" text,
	"access_token_expires_at" timestamp with time zone,
	"refresh_token_expires_at" timestamp with time zone,
	"scope" text,
	"password" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "auth_sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"token" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "auth_verifications" (
	"id" text PRIMARY KEY NOT NULL,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "browser_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"purpose" text NOT NULL,
	"engine" text,
	"project_id" uuid,
	"profile_path" text NOT NULL,
	"status" text DEFAULT 'unknown' NOT NULL,
	"last_success_at" timestamp with time zone,
	"last_error" text,
	"volume_encrypted" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "browser_sessions_purpose_chk" CHECK (("browser_sessions"."purpose" = 'neuro' AND "browser_sessions"."engine" IS NOT NULL)
        OR ("browser_sessions"."purpose" IN ('wordstat', 'serp', 'render') AND "browser_sessions"."engine" IS NULL)),
	CONSTRAINT "browser_sessions_status_chk" CHECK ("browser_sessions"."status" IN ('active', 'expired', 'captcha', 'login_required', 'unknown'))
);
--> statement-breakpoint
CREATE TABLE "credentials" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid,
	"scope" text NOT NULL,
	"provider" text NOT NULL,
	"kind" text NOT NULL,
	"ciphertext" text NOT NULL,
	"iv" text NOT NULL,
	"tag" text NOT NULL,
	"key_version" integer NOT NULL,
	"status" text DEFAULT 'unknown' NOT NULL,
	"last_checked_at" timestamp with time zone,
	"meta" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "credentials_scope_chk" CHECK ("credentials"."scope" IN ('workspace', 'project')),
	CONSTRAINT "credentials_kind_chk" CHECK ("credentials"."kind" IN ('oauth', 'static')),
	CONSTRAINT "credentials_status_chk" CHECK ("credentials"."status" IN ('valid', 'expired', 'revoked', 'unknown')),
	CONSTRAINT "credentials_scope_project_chk" CHECK (("credentials"."scope" = 'project' AND "credentials"."project_id" IS NOT NULL) OR ("credentials"."scope" = 'workspace' AND "credentials"."project_id" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "project_integrations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"credential_id" uuid,
	"webmaster_host_id" text,
	"metrika_counter_id" text,
	"gsc_property" text,
	"wordstat_region" text,
	"search_api_enabled" boolean DEFAULT false NOT NULL,
	"direct_account_id" text,
	"status" text DEFAULT 'ok' NOT NULL,
	"last_sync_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_integrations_status_chk" CHECK ("project_integrations"."status" IN ('ok', 'no_rights', 'broken'))
);
--> statement-breakpoint
CREATE TABLE "projects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"owner_id" uuid NOT NULL,
	"name" text NOT NULL,
	"domain" text NOT NULL,
	"settings" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"email" text NOT NULL,
	"name" text NOT NULL,
	"role" text DEFAULT 'user' NOT NULL,
	"email_verified" boolean DEFAULT false NOT NULL,
	"image" text,
	"blocked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_role_chk" CHECK ("users"."role" IN ('user', 'admin'))
);
--> statement-breakpoint
CREATE TABLE "workspaces" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "error_classes" (
	"code" text PRIMARY KEY NOT NULL,
	"retryable" boolean NOT NULL,
	"user_message_ru" text NOT NULL,
	"severity" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "evidence_objects" (
	"sha256" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"size" integer NOT NULL,
	"path" text NOT NULL,
	"redacted" boolean DEFAULT true NOT NULL,
	"refcount" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "findings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"rule_id" text NOT NULL,
	"severity" text NOT NULL,
	"url" text,
	"evidence_refs" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "findings_severity_chk" CHECK ("findings"."severity" IN ('info', 'warning', 'critical'))
);
--> statement-breakpoint
CREATE TABLE "jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"lane" text NOT NULL,
	"method" text,
	"unit_index" integer,
	"depends_on" jsonb,
	"idempotency_key" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"cursor" jsonb,
	"deferrals" integer DEFAULT 0 NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 3 NOT NULL,
	"locked_by" text,
	"locked_at" timestamp with time zone,
	"heartbeat_at" timestamp with time zone,
	"cancel_requested" boolean DEFAULT false NOT NULL,
	"completeness" numeric(3, 2),
	"error_class" text,
	"last_error" text,
	"last_error_detail" text,
	"cost_estimate" numeric(12, 4) DEFAULT 0 NOT NULL,
	"available_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "jobs_lane_chk" CHECK ("jobs"."lane" IN ('service', 'browser')),
	CONSTRAINT "jobs_method_chk" CHECK ("jobs"."method" IS NULL OR "jobs"."method" IN ('cloud', 'browser', 'auto')),
	CONSTRAINT "jobs_status_chk" CHECK ("jobs"."status" IN ('queued', 'running', 'paused', 'done', 'failed', 'dead', 'cancelled')),
	CONSTRAINT "jobs_completeness_chk" CHECK ("jobs"."completeness" IS NULL OR ("jobs"."completeness" >= 0 AND "jobs"."completeness" <= 1))
);
--> statement-breakpoint
CREATE TABLE "jobs_archive" (
	"id" uuid PRIMARY KEY NOT NULL,
	"run_id" uuid,
	"kind" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"lane" text NOT NULL,
	"method" text,
	"unit_index" integer,
	"depends_on" jsonb,
	"idempotency_key" text NOT NULL,
	"status" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 3 NOT NULL,
	"completeness" numeric(3, 2),
	"error_class" text,
	"last_error" text,
	"last_error_detail" text,
	"created_at" timestamp with time zone NOT NULL,
	"archived_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_reason" text
);
--> statement-breakpoint
CREATE TABLE "llm_cache" (
	"key_sha256" text PRIMARY KEY NOT NULL,
	"scope" text NOT NULL,
	"project_id" uuid,
	"model" text NOT NULL,
	"prompt_version" text NOT NULL,
	"input_hash" text NOT NULL,
	"output" jsonb NOT NULL,
	"cost" numeric(12, 6) DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "llm_cache_scope_chk" CHECK (("llm_cache"."scope" = 'client' AND "llm_cache"."project_id" IS NOT NULL)
        OR ("llm_cache"."scope" = 'reference' AND "llm_cache"."project_id" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "pipeline_steps" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"pipeline_id" uuid NOT NULL,
	"tool_id" text NOT NULL,
	"order" integer NOT NULL,
	"depends_on" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"input" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"output_ref" text,
	"status" text DEFAULT 'queued' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pipelines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid,
	"template_id" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "report_evidence_refs" (
	"report_id" uuid NOT NULL,
	"evidence_sha256" text NOT NULL,
	"section" text NOT NULL,
	"evidence_available" boolean DEFAULT true NOT NULL,
	CONSTRAINT "report_evidence_refs_section_chk" CHECK ("report_evidence_refs"."section" ~ '^[a-z][a-z0-9_]{0,63}$')
);
--> statement-breakpoint
CREATE TABLE "reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"template" text NOT NULL,
	"format" text NOT NULL,
	"path" text,
	"evidence_complete" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reports_format_chk" CHECK ("reports"."format" IN ('docx', 'xlsx', 'csv', 'pdf'))
);
--> statement-breakpoint
CREATE TABLE "runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid,
	"kind" text NOT NULL,
	"tool_id" text,
	"status" text DEFAULT 'queued' NOT NULL,
	"manifest" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"cost_usd" numeric(12, 6) DEFAULT 0 NOT NULL,
	"credits_reserved" numeric(12, 4) DEFAULT 0 NOT NULL,
	"credits_used" numeric(12, 4) DEFAULT 0 NOT NULL,
	"initiated_by" uuid NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"parent_run_id" uuid,
	"degradations" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "runs_kind_chk" CHECK ("runs"."kind" IN ('audit', 'tool', 'pipeline', 'import', 'neuro')),
	CONSTRAINT "runs_status_chk" CHECK ("runs"."status" IN ('queued', 'running', 'paused', 'done', 'partial', 'failed', 'cancelled'))
);
--> statement-breakpoint
CREATE TABLE "scores" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"scope" text NOT NULL,
	"url" text,
	"value" numeric(6, 2) NOT NULL,
	"breakdown" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"scoring_version" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "scores_kind_chk" CHECK ("scores"."kind" IN ('seo', 'geo', 'aeo', 'a11y', 'perf', 'neuro', 'text', 'optimization')),
	CONSTRAINT "scores_scope_chk" CHECK ("scores"."scope" IN ('site', 'page', 'prompt_set'))
);
--> statement-breakpoint
CREATE TABLE "skill_versions" (
	"skill_id" text NOT NULL,
	"version" text NOT NULL,
	"kind" text NOT NULL,
	"content_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "crawl_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"src" text NOT NULL,
	"dst" text NOT NULL,
	"anchor" text,
	"rel" text,
	"internal" boolean DEFAULT true NOT NULL
);
--> statement-breakpoint
CREATE TABLE "crawl_pages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"url" text NOT NULL,
	"final_url" text,
	"status" integer,
	"depth" integer DEFAULT 0 NOT NULL,
	"rendered" boolean DEFAULT false NOT NULL,
	"evidence_ref" text,
	"meta" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cluster_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"cluster_id" uuid NOT NULL,
	"keyword_id" uuid NOT NULL,
	"status" text NOT NULL,
	CONSTRAINT "cluster_items_status_chk" CHECK ("cluster_items"."status" IN ('clustered', 'unclustered'))
);
--> statement-breakpoint
CREATE TABLE "clusters" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"set_id" uuid,
	"method" text NOT NULL,
	"threshold" integer,
	"region" text,
	"engine" text,
	"status" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "clusters_method_chk" CHECK ("clusters"."method" IN ('soft', 'hard', 'lemma', 'mask')),
	CONSTRAINT "clusters_status_chk" CHECK ("clusters"."status" IN ('complete', 'partial'))
);
--> statement-breakpoint
CREATE TABLE "competitor_candidates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"domain" text NOT NULL,
	"source" text NOT NULL,
	"queries_seen" integer DEFAULT 0 NOT NULL,
	"top3_count" integer DEFAULT 0 NOT NULL,
	"top10_count" integer DEFAULT 0 NOT NULL,
	"top50_count" integer DEFAULT 0 NOT NULL,
	"weighted_visibility" numeric(12, 4),
	"sov" numeric(6, 4),
	"closeness" numeric(6, 4),
	"co_visibility" numeric(6, 4),
	"site_type" text,
	"direct_competitor" boolean DEFAULT false NOT NULL,
	"first_seen" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen" timestamp with time zone DEFAULT now() NOT NULL,
	"status" text DEFAULT 'candidate' NOT NULL,
	"run_id" uuid,
	CONSTRAINT "competitor_candidates_source_chk" CHECK ("competitor_candidates"."source" IN ('manual', 'serp_discovery', 'real_queries', 'topvisor', 'seed_crawl')),
	CONSTRAINT "competitor_candidates_status_chk" CHECK ("competitor_candidates"."status" IN ('candidate', 'tracked', 'ignored'))
);
--> statement-breakpoint
CREATE TABLE "competitor_positions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"keyword_id" uuid NOT NULL,
	"competitor_domain" text NOT NULL,
	"date" date NOT NULL,
	"region" text NOT NULL,
	"device" text NOT NULL,
	"engine" text NOT NULL,
	"position" integer NOT NULL,
	"url" text,
	"source" text NOT NULL,
	"source_ref" text,
	CONSTRAINT "competitor_positions_source_chk" CHECK ("competitor_positions"."source" IN ('topvisor', 'serp'))
);
--> statement-breakpoint
CREATE TABLE "competitor_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"date" date NOT NULL,
	"region" text,
	"device" text,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"tracked_set_hash" text
);
--> statement-breakpoint
CREATE TABLE "import_errors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"import_file_id" uuid NOT NULL,
	"row" integer NOT NULL,
	"field" text,
	"reason" text NOT NULL,
	"raw" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "import_files" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"original_name" text NOT NULL,
	"evidence_ref" text,
	"encoding" text,
	"delimiter" text,
	"rows_total" integer DEFAULT 0 NOT NULL,
	"rows_ok" integer DEFAULT 0 NOT NULL,
	"rows_error" integer DEFAULT 0 NOT NULL,
	"mapping_id" uuid,
	"status" text DEFAULT 'uploaded' NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "import_files_kind_chk" CHECK ("import_files"."kind" IN ('topvisor', 'keywords', 'urls', 'generic'))
);
--> statement-breakpoint
CREATE TABLE "import_mappings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"mapping" jsonb NOT NULL,
	"presets" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_by" uuid NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "keyword_sets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"source" text DEFAULT 'manual' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "keyword_sets_source_chk" CHECK ("keyword_sets"."source" IN ('manual', 'import', 'suggest', 'wordstat', 'webmaster', 'gsc', 'competitor'))
);
--> statement-breakpoint
CREATE TABLE "keyword_targets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"keyword_id" uuid NOT NULL,
	"url" text NOT NULL,
	"is_primary" boolean DEFAULT false NOT NULL,
	"url_group_id" uuid
);
--> statement-breakpoint
CREATE TABLE "keywords" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"set_id" uuid NOT NULL,
	"phrase" text NOT NULL,
	"lemma_key" text,
	"region" text,
	"engine" text,
	"device_default" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "positions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"keyword_id" uuid NOT NULL,
	"date" date NOT NULL,
	"region" text NOT NULL,
	"device" text NOT NULL,
	"engine" text NOT NULL,
	"organic_position" integer,
	"ranking_url" text,
	"our_urls" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"serp_features" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"source" text NOT NULL,
	"source_ref" text,
	"status" text NOT NULL,
	"depth_checked" integer,
	"is_canonical" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "positions_source_chk" CHECK ("positions"."source" IN ('topvisor', 'serp', 'manual')),
	CONSTRAINT "positions_status_chk" CHECK ("positions"."status" IN ('found', 'not_found', 'unavailable')),
	CONSTRAINT "positions_device_chk" CHECK ("positions"."device" IN ('desktop', 'mobile', 'tablet')),
	CONSTRAINT "positions_position_chk" CHECK (("positions"."status" = 'found' AND "positions"."organic_position" IS NOT NULL AND "positions"."organic_position" >= 1)
        OR ("positions"."status" <> 'found' AND "positions"."organic_position" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "project_competitors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"domain" text NOT NULL,
	"name" text,
	"site_type" text,
	"added_by" uuid,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	"notes" text
);
--> statement-breakpoint
CREATE TABLE "query_metrics" (
	"keyword_id" uuid NOT NULL,
	"region" text NOT NULL,
	"intent" text,
	"geo_dependence" numeric(4, 3),
	"localization" text,
	"commerciality" numeric(5, 2),
	"competition" numeric(5, 2),
	"theme_words" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "serp_cache" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"engine" text NOT NULL,
	"query" text NOT NULL,
	"region" text NOT NULL,
	"device" text NOT NULL,
	"method" text NOT NULL,
	"fetched_at" timestamp with time zone NOT NULL,
	"evidence_ref" text,
	"organic_results" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"serp_features" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"provider" text NOT NULL,
	"project_id" uuid,
	"origin_project_ref" uuid,
	CONSTRAINT "serp_cache_method_chk" CHECK ("serp_cache"."method" IN ('cloud', 'browser')),
	CONSTRAINT "serp_cache_device_chk" CHECK ("serp_cache"."device" IN ('desktop', 'mobile', 'tablet'))
);
--> statement-breakpoint
CREATE TABLE "suggest_cache" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"query" text NOT NULL,
	"engine" text NOT NULL,
	"region" text NOT NULL,
	"suggestions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"fetched_at" timestamp with time zone NOT NULL,
	"project_id" uuid,
	"origin_project_ref" uuid
);
--> statement-breakpoint
CREATE TABLE "url_groups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"urls" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wordstat_results" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"keyword_id" uuid,
	"project_id" uuid,
	"origin_project_ref" uuid,
	"phrase" text NOT NULL,
	"region" text NOT NULL,
	"freq_type" text NOT NULL,
	"shows" integer NOT NULL,
	"source" text NOT NULL,
	"collected_at" timestamp with time zone NOT NULL,
	"evidence_ref" text,
	CONSTRAINT "wordstat_freq_type_chk" CHECK ("wordstat_results"."freq_type" IN ('base', 'phrase', 'exact', 'source_unspecified')),
	CONSTRAINT "wordstat_source_chk" CHECK ("wordstat_results"."source" IN ('cloud', 'agent', 'topvisor', 'direct'))
);
--> statement-breakpoint
CREATE TABLE "domain_facts" (
	"domain" text PRIMARY KEY NOT NULL,
	"iks" integer,
	"iks_checked_at" timestamp with time zone,
	"ssl" boolean,
	"whois_created" timestamp with time zone,
	"first_indexed_hint" timestamp with time zone,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "filter_checks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"url" text,
	"signals" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"verdict" text NOT NULL,
	"confidence" numeric(5, 2) NOT NULL,
	"baseline" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "index_checks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"url" text NOT NULL,
	"source" text NOT NULL,
	"status" text NOT NULL,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"evidence_ref" text,
	CONSTRAINT "index_checks_source_chk" CHECK ("index_checks"."source" IN ('gsc_inspection', 'webmaster', 'serp_site')),
	CONSTRAINT "index_checks_status_chk" CHECK ("index_checks"."status" IN ('indexed', 'not_indexed', 'unknown'))
);
--> statement-breakpoint
CREATE TABLE "mirrors_cache" (
	"domain" text PRIMARY KEY NOT NULL,
	"variants" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"main_mirror" text,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "project_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"date" date NOT NULL,
	"title" text NOT NULL,
	"kind" text NOT NULL,
	"description" text,
	"url_group_id" uuid,
	CONSTRAINT "project_events_kind_chk" CHECK ("project_events"."kind" IN ('edit', 'release', 'campaign', 'external', 'todo_done'))
);
--> statement-breakpoint
CREATE TABLE "project_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"date" date NOT NULL,
	"label" text NOT NULL,
	"kind" text NOT NULL,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"run_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_snapshots_kind_chk" CHECK ("project_snapshots"."kind" IN ('manual', 'scheduled', 'update'))
);
--> statement-breakpoint
CREATE TABLE "subdomains_cache" (
	"domain" text NOT NULL,
	"subdomain" text NOT NULL,
	"source" text NOT NULL,
	"resolved" boolean,
	"indexed" boolean,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "todo_tasks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"task_key" text NOT NULL,
	"source_kind" text NOT NULL,
	"source_ref" text,
	"rule_id" text,
	"scope" text NOT NULL,
	"scope_ref" text,
	"title_ru" text NOT NULL,
	"impact" numeric(5, 2) NOT NULL,
	"effort" numeric(5, 2) NOT NULL,
	"priority" numeric(6, 2) NOT NULL,
	"affected" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"assignee_id" uuid,
	"due_date" date,
	"first_seen_run" uuid,
	"last_seen_run" uuid,
	"resolved_run" uuid,
	"ignore_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "todo_tasks_status_chk" CHECK ("todo_tasks"."status" IN ('open', 'in_progress', 'done', 'ignored', 'resolved_auto')),
	CONSTRAINT "todo_tasks_scope_chk" CHECK ("todo_tasks"."scope" IN ('site', 'url_group', 'page'))
);
--> statement-breakpoint
CREATE TABLE "traffic_daily" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"date" date NOT NULL,
	"source" text NOT NULL,
	"channel" text DEFAULT 'all' NOT NULL,
	"sessions" integer DEFAULT 0 NOT NULL,
	"users" integer DEFAULT 0 NOT NULL,
	"bounce_rate" numeric(5, 2),
	"avg_duration" integer,
	"depth" numeric(6, 2),
	"goals" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "traffic_daily_source_chk" CHECK ("traffic_daily"."source" IN ('metrika', 'gsc'))
);
--> statement-breakpoint
CREATE TABLE "webmaster_daily" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"date" date NOT NULL,
	"impressions" integer DEFAULT 0 NOT NULL,
	"clicks" integer DEFAULT 0 NOT NULL,
	"ctr" numeric(5, 2),
	"avg_position" numeric(6, 2),
	"indexed_pages" integer,
	"crawl_errors" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ai_checks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"prompt_id" uuid NOT NULL,
	"engine" text NOT NULL,
	"region" text,
	"device" text DEFAULT 'desktop' NOT NULL,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"answer_ref" text,
	"screenshot_ref" text,
	"answer_text" text,
	"sources" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"brand_mentions" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"competitor_mentions" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"fanout_queries" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"site_cited" boolean DEFAULT false NOT NULL,
	"site_source_position" integer,
	"status" text NOT NULL,
	"method" text DEFAULT 'browser' NOT NULL,
	"session_id" uuid,
	CONSTRAINT "ai_checks_status_chk" CHECK ("ai_checks"."status" IN ('ok', 'login_required', 'captcha', 'unavailable', 'no_answer')),
	CONSTRAINT "ai_checks_method_chk" CHECK ("ai_checks"."method" = 'browser'),
	CONSTRAINT "ai_checks_engine_chk" CHECK ("ai_checks"."engine" IN ('yandex','google','chatgpt','perplexity','deepseek','qwen'))
);
--> statement-breakpoint
CREATE TABLE "neuro_metrics_daily" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"set_id" uuid NOT NULL,
	"engine" text NOT NULL,
	"date" date NOT NULL,
	"prompts_checked" integer DEFAULT 0 NOT NULL,
	"mention_rate" numeric(5, 4),
	"citation_rate" numeric(5, 4),
	"avg_source_position" numeric(6, 2),
	"sov" numeric(6, 4),
	"sov_tracked" numeric(6, 4),
	"geo_rank" numeric(5, 2),
	"base_size" integer DEFAULT 0 NOT NULL,
	"breakdown" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"tracked_set_hash" text,
	CONSTRAINT "neuro_metrics_engine_chk" CHECK ("neuro_metrics_daily"."engine" IN ('yandex','google','chatgpt','perplexity','deepseek','qwen'))
);
--> statement-breakpoint
CREATE TABLE "neuro_prompt_sets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"brand" text NOT NULL,
	"domain" text NOT NULL,
	"competitors" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"region" text,
	"language" text DEFAULT 'ru' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "neuro_prompts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"set_id" uuid NOT NULL,
	"text" text NOT NULL,
	"intent_tag" text,
	"priority" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "config_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"version" text NOT NULL,
	"content_hash" text NOT NULL,
	"active_from" timestamp with time zone DEFAULT now() NOT NULL,
	"active_to" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"notes" text,
	CONSTRAINT "config_versions_kind_chk" CHECK ("config_versions"."kind" IN ('scoring', 'ruleset', 'dictionaries', 'url_norm', 'serp_parsers', 'neuro_parsers', 'prompts'))
);
--> statement-breakpoint
CREATE TABLE "credit_ledger" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"run_id" uuid,
	"delta" numeric(12, 4) NOT NULL,
	"reason" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "credits" (
	"user_id" uuid NOT NULL,
	"date" date NOT NULL,
	"used" numeric(12, 4) DEFAULT 0 NOT NULL,
	"reserved" numeric(12, 4) DEFAULT 0 NOT NULL,
	"daily_limit" numeric(12, 4) NOT NULL
);
--> statement-breakpoint
CREATE TABLE "dictionaries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"version" text NOT NULL,
	"entries" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dictionaries_kind_chk" CHECK ("dictionaries"."kind" IN ('intent_markers', 'commercial_signals', 'stopwords', 'ai_bots', 'aggregator_domains', 'topvisor_column_synonyms'))
);
--> statement-breakpoint
CREATE TABLE "llm_models" (
	"id" text PRIMARY KEY NOT NULL,
	"display_name" text NOT NULL,
	"api_family" text,
	"context_window" integer,
	"capabilities" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"pricing" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"billing" text NOT NULL,
	"go_monthly_limit" numeric(12, 2),
	"retention_days" integer,
	"trains_on_data" boolean DEFAULT false NOT NULL,
	"region_restrictions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"available_via" text NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"health" text DEFAULT 'unknown' NOT NULL,
	"synced_at" timestamp with time zone,
	CONSTRAINT "llm_models_billing_chk" CHECK ("llm_models"."billing" IN ('go_included', 'balance', 'free_opencode_only')),
	CONSTRAINT "llm_models_available_chk" CHECK ("llm_models"."available_via" IN ('api', 'opencode', 'both'))
);
--> statement-breakpoint
CREATE TABLE "llm_policy" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"mode" text DEFAULT 'strict' NOT NULL,
	"per_model_overrides" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"version" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "llm_settings" (
	"workspace_id" uuid NOT NULL,
	"task" text NOT NULL,
	"model_id" text NOT NULL,
	"fallback" jsonb DEFAULT '[]'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "notification_prefs" (
	"user_id" uuid NOT NULL,
	"project_id" uuid,
	"events" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "notification_rules" (
	"workspace_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"dedup_window_minutes" integer DEFAULT 0 NOT NULL,
	"severity" text NOT NULL,
	"action_required" boolean DEFAULT false NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL
);
--> statement-breakpoint
CREATE TABLE "notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"project_id" uuid,
	"kind" text NOT NULL,
	"severity" text NOT NULL,
	"title_ru" text NOT NULL,
	"body_ru" text DEFAULT '' NOT NULL,
	"entity_type" text,
	"entity_id" text,
	"action_required" boolean DEFAULT false NOT NULL,
	"dedup_key" text,
	"read_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone,
	CONSTRAINT "notifications_severity_chk" CHECK ("notifications"."severity" IN ('info', 'warning', 'critical'))
);
--> statement-breakpoint
CREATE TABLE "provider_budgets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"period" text NOT NULL,
	"limit_amount" numeric(12, 4) NOT NULL,
	"currency" text NOT NULL,
	"used_amount" numeric(12, 4) DEFAULT 0 NOT NULL,
	"reserved_amount" numeric(12, 4) DEFAULT 0 NOT NULL,
	"reset_at" timestamp with time zone NOT NULL,
	"hard_stop" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "provider_budgets_provider_chk" CHECK ("provider_budgets"."provider" IN ('yandex_cloud_search', 'yandex_cloud_wordstat', 'llm_go', 'embeddings')),
	CONSTRAINT "provider_budgets_period_chk" CHECK ("provider_budgets"."period" IN ('daily', 'monthly')),
	CONSTRAINT "provider_budgets_currency_chk" CHECK ("provider_budgets"."currency" IN ('RUB', 'USD'))
);
--> statement-breakpoint
CREATE TABLE "provider_usage_ledger" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider" text NOT NULL,
	"run_id" uuid,
	"units" numeric(12, 4) NOT NULL,
	"amount" numeric(12, 6) NOT NULL,
	"currency" text NOT NULL,
	"attempt_no" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"meta" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "regions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"engine" text NOT NULL,
	"code" text NOT NULL,
	"name_ru" text NOT NULL,
	"parent_id" uuid,
	"country" text,
	CONSTRAINT "regions_engine_chk" CHECK ("regions"."engine" IN ('yandex', 'google'))
);
--> statement-breakpoint
CREATE TABLE "scoring_config" (
	"version" text PRIMARY KEY NOT NULL,
	"penalties" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"aeo_weights" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"geo_weights" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"neuro_weights" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"thresholds" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"rule_impact" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "share_link_views" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"link_id" uuid NOT NULL,
	"ip" text,
	"ua" text,
	"viewed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "share_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"target_type" text NOT NULL,
	"target_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"password_hash" text,
	"expires_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"allow_download" boolean DEFAULT false NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"view_count" integer DEFAULT 0 NOT NULL,
	"last_view_at" timestamp with time zone,
	CONSTRAINT "share_links_target_chk" CHECK ("share_links"."target_type" IN ('report', 'snapshot', 'neuro_report'))
);
--> statement-breakpoint
CREATE TABLE "tool_costs" (
	"tool_id" text PRIMARY KEY NOT NULL,
	"credits_per_unit" numeric(12, 4) NOT NULL,
	"unit" text DEFAULT 'unit' NOT NULL
);
--> statement-breakpoint
ALTER TABLE "acceptances" ADD CONSTRAINT "acceptances_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auth_accounts" ADD CONSTRAINT "auth_accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auth_sessions" ADD CONSTRAINT "auth_sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "browser_sessions" ADD CONSTRAINT "browser_sessions_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credentials" ADD CONSTRAINT "credentials_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credentials" ADD CONSTRAINT "credentials_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_integrations" ADD CONSTRAINT "project_integrations_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_integrations" ADD CONSTRAINT "project_integrations_credential_id_credentials_id_fk" FOREIGN KEY ("credential_id") REFERENCES "public"."credentials"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "findings" ADD CONSTRAINT "findings_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_error_class_error_classes_code_fk" FOREIGN KEY ("error_class") REFERENCES "public"."error_classes"("code") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "llm_cache" ADD CONSTRAINT "llm_cache_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pipeline_steps" ADD CONSTRAINT "pipeline_steps_pipeline_id_pipelines_id_fk" FOREIGN KEY ("pipeline_id") REFERENCES "public"."pipelines"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pipelines" ADD CONSTRAINT "pipelines_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_evidence_refs" ADD CONSTRAINT "report_evidence_refs_report_id_reports_id_fk" FOREIGN KEY ("report_id") REFERENCES "public"."reports"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reports" ADD CONSTRAINT "reports_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_initiated_by_users_id_fk" FOREIGN KEY ("initiated_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scores" ADD CONSTRAINT "scores_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crawl_links" ADD CONSTRAINT "crawl_links_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crawl_pages" ADD CONSTRAINT "crawl_pages_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cluster_items" ADD CONSTRAINT "cluster_items_cluster_id_clusters_id_fk" FOREIGN KEY ("cluster_id") REFERENCES "public"."clusters"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cluster_items" ADD CONSTRAINT "cluster_items_keyword_id_keywords_id_fk" FOREIGN KEY ("keyword_id") REFERENCES "public"."keywords"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "clusters" ADD CONSTRAINT "clusters_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "clusters" ADD CONSTRAINT "clusters_set_id_keyword_sets_id_fk" FOREIGN KEY ("set_id") REFERENCES "public"."keyword_sets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "competitor_candidates" ADD CONSTRAINT "competitor_candidates_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "competitor_candidates" ADD CONSTRAINT "competitor_candidates_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "competitor_positions" ADD CONSTRAINT "competitor_positions_keyword_id_keywords_id_fk" FOREIGN KEY ("keyword_id") REFERENCES "public"."keywords"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "competitor_snapshots" ADD CONSTRAINT "competitor_snapshots_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_errors" ADD CONSTRAINT "import_errors_import_file_id_import_files_id_fk" FOREIGN KEY ("import_file_id") REFERENCES "public"."import_files"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_files" ADD CONSTRAINT "import_files_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_files" ADD CONSTRAINT "import_files_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_mappings" ADD CONSTRAINT "import_mappings_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_mappings" ADD CONSTRAINT "import_mappings_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "keyword_sets" ADD CONSTRAINT "keyword_sets_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "keyword_targets" ADD CONSTRAINT "keyword_targets_keyword_id_keywords_id_fk" FOREIGN KEY ("keyword_id") REFERENCES "public"."keywords"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "keyword_targets" ADD CONSTRAINT "keyword_targets_url_group_id_url_groups_id_fk" FOREIGN KEY ("url_group_id") REFERENCES "public"."url_groups"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "keywords" ADD CONSTRAINT "keywords_set_id_keyword_sets_id_fk" FOREIGN KEY ("set_id") REFERENCES "public"."keyword_sets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "positions" ADD CONSTRAINT "positions_keyword_id_keywords_id_fk" FOREIGN KEY ("keyword_id") REFERENCES "public"."keywords"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_competitors" ADD CONSTRAINT "project_competitors_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_competitors" ADD CONSTRAINT "project_competitors_added_by_users_id_fk" FOREIGN KEY ("added_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "query_metrics" ADD CONSTRAINT "query_metrics_keyword_id_keywords_id_fk" FOREIGN KEY ("keyword_id") REFERENCES "public"."keywords"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "serp_cache" ADD CONSTRAINT "serp_cache_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "suggest_cache" ADD CONSTRAINT "suggest_cache_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "url_groups" ADD CONSTRAINT "url_groups_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wordstat_results" ADD CONSTRAINT "wordstat_results_keyword_id_keywords_id_fk" FOREIGN KEY ("keyword_id") REFERENCES "public"."keywords"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wordstat_results" ADD CONSTRAINT "wordstat_results_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "filter_checks" ADD CONSTRAINT "filter_checks_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "index_checks" ADD CONSTRAINT "index_checks_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_events" ADD CONSTRAINT "project_events_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_snapshots" ADD CONSTRAINT "project_snapshots_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_snapshots" ADD CONSTRAINT "project_snapshots_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_snapshots" ADD CONSTRAINT "project_snapshots_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "todo_tasks" ADD CONSTRAINT "todo_tasks_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "todo_tasks" ADD CONSTRAINT "todo_tasks_assignee_id_users_id_fk" FOREIGN KEY ("assignee_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "todo_tasks" ADD CONSTRAINT "todo_tasks_first_seen_run_runs_id_fk" FOREIGN KEY ("first_seen_run") REFERENCES "public"."runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "todo_tasks" ADD CONSTRAINT "todo_tasks_last_seen_run_runs_id_fk" FOREIGN KEY ("last_seen_run") REFERENCES "public"."runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "todo_tasks" ADD CONSTRAINT "todo_tasks_resolved_run_runs_id_fk" FOREIGN KEY ("resolved_run") REFERENCES "public"."runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "traffic_daily" ADD CONSTRAINT "traffic_daily_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webmaster_daily" ADD CONSTRAINT "webmaster_daily_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_checks" ADD CONSTRAINT "ai_checks_prompt_id_neuro_prompts_id_fk" FOREIGN KEY ("prompt_id") REFERENCES "public"."neuro_prompts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "neuro_metrics_daily" ADD CONSTRAINT "neuro_metrics_daily_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "neuro_metrics_daily" ADD CONSTRAINT "neuro_metrics_daily_set_id_neuro_prompt_sets_id_fk" FOREIGN KEY ("set_id") REFERENCES "public"."neuro_prompt_sets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "neuro_prompt_sets" ADD CONSTRAINT "neuro_prompt_sets_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "neuro_prompts" ADD CONSTRAINT "neuro_prompts_set_id_neuro_prompt_sets_id_fk" FOREIGN KEY ("set_id") REFERENCES "public"."neuro_prompt_sets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "config_versions" ADD CONSTRAINT "config_versions_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_ledger" ADD CONSTRAINT "credit_ledger_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_ledger" ADD CONSTRAINT "credit_ledger_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credits" ADD CONSTRAINT "credits_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "llm_policy" ADD CONSTRAINT "llm_policy_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "llm_settings" ADD CONSTRAINT "llm_settings_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "llm_settings" ADD CONSTRAINT "llm_settings_model_id_llm_models_id_fk" FOREIGN KEY ("model_id") REFERENCES "public"."llm_models"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_prefs" ADD CONSTRAINT "notification_prefs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_prefs" ADD CONSTRAINT "notification_prefs_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_rules" ADD CONSTRAINT "notification_rules_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_budgets" ADD CONSTRAINT "provider_budgets_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_usage_ledger" ADD CONSTRAINT "provider_usage_ledger_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "share_link_views" ADD CONSTRAINT "share_link_views_link_id_share_links_id_fk" FOREIGN KEY ("link_id") REFERENCES "public"."share_links"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "share_links" ADD CONSTRAINT "share_links_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "share_links" ADD CONSTRAINT "share_links_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "acceptances_user_kind_version_uq" ON "acceptances" USING btree ("user_id","kind","version");--> statement-breakpoint
CREATE UNIQUE INDEX "api_keys_hashed_uq" ON "api_keys" USING btree ("hashed");--> statement-breakpoint
CREATE INDEX "audit_log_created_idx" ON "audit_log" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "audit_log_user_idx" ON "audit_log" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "auth_accounts_user_idx" ON "auth_accounts" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "auth_sessions_token_uq" ON "auth_sessions" USING btree ("token");--> statement-breakpoint
CREATE INDEX "auth_sessions_user_idx" ON "auth_sessions" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "browser_sessions_identity_uq" ON "browser_sessions" USING btree ("purpose",coalesce("engine", ''),coalesce("project_id", '00000000-0000-0000-0000-000000000000'::uuid));--> statement-breakpoint
CREATE INDEX "credentials_workspace_idx" ON "credentials" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "credentials_project_idx" ON "credentials" USING btree ("project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "project_integrations_project_uq" ON "project_integrations" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "projects_workspace_idx" ON "projects" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "projects_owner_idx" ON "projects" USING btree ("owner_id");--> statement-breakpoint
CREATE UNIQUE INDEX "projects_workspace_domain_uq" ON "projects" USING btree ("workspace_id","domain");--> statement-breakpoint
CREATE UNIQUE INDEX "users_email_uq" ON "users" USING btree (lower("email"));--> statement-breakpoint
CREATE INDEX "users_workspace_idx" ON "users" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "evidence_objects_expires_idx" ON "evidence_objects" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "evidence_objects_kind_idx" ON "evidence_objects" USING btree ("kind");--> statement-breakpoint
CREATE INDEX "findings_run_rule_idx" ON "findings" USING btree ("run_id","rule_id");--> statement-breakpoint
CREATE INDEX "findings_url_idx" ON "findings" USING btree ("url");--> statement-breakpoint
CREATE INDEX "jobs_run_status_idx" ON "jobs" USING btree ("run_id","status");--> statement-breakpoint
CREATE INDEX "jobs_claim_idx" ON "jobs" USING btree ("status","lane","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "jobs_run_idempotency_uq" ON "jobs" USING btree ("run_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "llm_cache_project_idx" ON "llm_cache" USING btree ("project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "pipeline_steps_order_uq" ON "pipeline_steps" USING btree ("pipeline_id","order");--> statement-breakpoint
CREATE UNIQUE INDEX "report_evidence_refs_pk" ON "report_evidence_refs" USING btree ("report_id","evidence_sha256","section");--> statement-breakpoint
CREATE INDEX "report_evidence_refs_evidence_idx" ON "report_evidence_refs" USING btree ("evidence_sha256");--> statement-breakpoint
CREATE INDEX "runs_project_idx" ON "runs" USING btree ("project_id","created_at");--> statement-breakpoint
CREATE INDEX "runs_status_idx" ON "runs" USING btree ("status");--> statement-breakpoint
CREATE INDEX "runs_parent_idx" ON "runs" USING btree ("parent_run_id");--> statement-breakpoint
CREATE INDEX "scores_run_kind_idx" ON "scores" USING btree ("run_id","kind");--> statement-breakpoint
CREATE UNIQUE INDEX "skill_versions_pk" ON "skill_versions" USING btree ("skill_id","version");--> statement-breakpoint
CREATE INDEX "crawl_links_run_src_idx" ON "crawl_links" USING btree ("run_id","src");--> statement-breakpoint
CREATE INDEX "crawl_links_run_dst_idx" ON "crawl_links" USING btree ("run_id","dst");--> statement-breakpoint
CREATE INDEX "crawl_links_run_internal_idx" ON "crawl_links" USING btree ("run_id","internal");--> statement-breakpoint
CREATE INDEX "crawl_pages_run_url_idx" ON "crawl_pages" USING btree ("run_id","url");--> statement-breakpoint
CREATE INDEX "crawl_pages_run_status_idx" ON "crawl_pages" USING btree ("run_id","status");--> statement-breakpoint
CREATE INDEX "clusters_project_idx" ON "clusters" USING btree ("project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "competitor_candidates_project_domain_uq" ON "competitor_candidates" USING btree ("project_id","domain");--> statement-breakpoint
CREATE INDEX "competitor_positions_keyword_idx" ON "competitor_positions" USING btree ("keyword_id","competitor_domain","date");--> statement-breakpoint
CREATE INDEX "competitor_snapshots_tracked_hash_idx" ON "competitor_snapshots" USING btree ("project_id","tracked_set_hash");--> statement-breakpoint
CREATE INDEX "import_files_project_idx" ON "import_files" USING btree ("project_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "import_mappings_scope_name_uq" ON "import_mappings" USING btree ("kind",coalesce("project_id", '00000000-0000-0000-0000-000000000000'::uuid),"name");--> statement-breakpoint
CREATE INDEX "keyword_sets_project_idx" ON "keyword_sets" USING btree ("project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "keyword_targets_keyword_url_uq" ON "keyword_targets" USING btree ("keyword_id","url");--> statement-breakpoint
CREATE UNIQUE INDEX "keywords_set_phrase_region_engine_uq" ON "keywords" USING btree ("set_id",md5(lower("phrase")),coalesce("region", ''),coalesce("engine", ''));--> statement-breakpoint
CREATE INDEX "keywords_lemma_idx" ON "keywords" USING btree ("lemma_key");--> statement-breakpoint
CREATE UNIQUE INDEX "positions_canonical_uq" ON "positions" USING btree ("keyword_id","date","region","device","engine") WHERE "positions"."is_canonical";--> statement-breakpoint
CREATE INDEX "positions_lookup_idx" ON "positions" USING btree ("keyword_id","date","region","device","engine");--> statement-breakpoint
CREATE UNIQUE INDEX "project_competitors_project_domain_uq" ON "project_competitors" USING btree ("project_id","domain");--> statement-breakpoint
CREATE UNIQUE INDEX "query_metrics_pk" ON "query_metrics" USING btree ("keyword_id","region");--> statement-breakpoint
CREATE INDEX "serp_cache_lookup_idx" ON "serp_cache" USING btree ("engine","query","region","device","method");--> statement-breakpoint
CREATE UNIQUE INDEX "suggest_cache_query_uq" ON "suggest_cache" USING btree ("query","engine","region");--> statement-breakpoint
CREATE UNIQUE INDEX "url_groups_project_name_uq" ON "url_groups" USING btree ("project_id","name");--> statement-breakpoint
CREATE INDEX "wordstat_phrase_region_idx" ON "wordstat_results" USING btree ("phrase","region","freq_type");--> statement-breakpoint
CREATE INDEX "filter_checks_project_idx" ON "filter_checks" USING btree ("project_id","checked_at");--> statement-breakpoint
CREATE INDEX "index_checks_project_url_idx" ON "index_checks" USING btree ("project_id","url","checked_at");--> statement-breakpoint
CREATE INDEX "project_events_project_date_idx" ON "project_events" USING btree ("project_id","date");--> statement-breakpoint
CREATE INDEX "project_snapshots_project_date_idx" ON "project_snapshots" USING btree ("project_id","date");--> statement-breakpoint
CREATE UNIQUE INDEX "subdomains_cache_pk" ON "subdomains_cache" USING btree ("domain","subdomain");--> statement-breakpoint
CREATE UNIQUE INDEX "todo_tasks_project_key_uq" ON "todo_tasks" USING btree ("project_id","task_key");--> statement-breakpoint
CREATE INDEX "todo_tasks_project_status_idx" ON "todo_tasks" USING btree ("project_id","status","priority");--> statement-breakpoint
CREATE UNIQUE INDEX "traffic_daily_uq" ON "traffic_daily" USING btree ("project_id","date","source","channel");--> statement-breakpoint
CREATE UNIQUE INDEX "webmaster_daily_uq" ON "webmaster_daily" USING btree ("project_id","date");--> statement-breakpoint
CREATE INDEX "ai_checks_prompt_engine_idx" ON "ai_checks" USING btree ("prompt_id","engine","checked_at");--> statement-breakpoint
CREATE INDEX "neuro_metrics_tracked_hash_idx" ON "neuro_metrics_daily" USING btree ("project_id","tracked_set_hash");--> statement-breakpoint
CREATE INDEX "neuro_prompts_set_idx" ON "neuro_prompts" USING btree ("set_id","priority");--> statement-breakpoint
CREATE UNIQUE INDEX "config_versions_kind_version_uq" ON "config_versions" USING btree ("kind","version");--> statement-breakpoint
CREATE INDEX "credit_ledger_user_idx" ON "credit_ledger" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "credits_pk" ON "credits" USING btree ("user_id","date");--> statement-breakpoint
CREATE UNIQUE INDEX "dictionaries_kind_version_uq" ON "dictionaries" USING btree ("kind","version");--> statement-breakpoint
CREATE UNIQUE INDEX "llm_settings_pk" ON "llm_settings" USING btree ("workspace_id","task");--> statement-breakpoint
CREATE UNIQUE INDEX "notification_prefs_pk" ON "notification_prefs" USING btree ("user_id",coalesce("project_id", '00000000-0000-0000-0000-000000000000'::uuid));--> statement-breakpoint
CREATE UNIQUE INDEX "notification_rules_pk" ON "notification_rules" USING btree ("workspace_id","kind");--> statement-breakpoint
CREATE INDEX "notifications_user_read_idx" ON "notifications" USING btree ("user_id","read_at");--> statement-breakpoint
CREATE INDEX "notifications_dedup_idx" ON "notifications" USING btree ("user_id","dedup_key","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "provider_budgets_scope_uq" ON "provider_budgets" USING btree ("workspace_id","provider","period");--> statement-breakpoint
CREATE INDEX "provider_usage_ledger_provider_idx" ON "provider_usage_ledger" USING btree ("provider","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "regions_engine_code_uq" ON "regions" USING btree ("engine","code");--> statement-breakpoint
CREATE UNIQUE INDEX "share_links_token_uq" ON "share_links" USING btree ("token_hash");