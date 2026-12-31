CREATE TABLE "wa_api_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" varchar(100) NOT NULL,
	"key_hash" varchar(128) NOT NULL,
	"key_prefix" varchar(16) NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"last_used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wa_api_keys_key_hash_unique" UNIQUE("key_hash")
);
--> statement-breakpoint
CREATE TABLE "wa_auth_keys" (
	"session_id" varchar(100) NOT NULL,
	"key_type" varchar(64) NOT NULL,
	"key_id" varchar(255) NOT NULL,
	"key_data" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pk_wa_auth_keys" PRIMARY KEY("session_id","key_type","key_id")
);
--> statement-breakpoint
CREATE TABLE "wa_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"session_id" varchar(100) NOT NULL,
	"wa_message_id" varchar(128) NOT NULL,
	"remote_jid" varchar(128) NOT NULL,
	"participant_jid" varchar(128),
	"from_me" boolean NOT NULL,
	"direction" varchar(10) NOT NULL,
	"message_type" varchar(40) NOT NULL,
	"text_content" text,
	"media_meta" jsonb,
	"raw_message" text,
	"status" varchar(30) DEFAULT 'PENDING' NOT NULL,
	"error_message" text,
	"external_ref" varchar(128),
	"message_timestamp" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wa_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"session_id" varchar(100) NOT NULL,
	"label" varchar(150),
	"tenant_id" varchar(100),
	"phone_number" varchar(30),
	"jid" varchar(100),
	"push_name" varchar(150),
	"status" varchar(30) DEFAULT 'DISCONNECTED' NOT NULL,
	"auth_method" varchar(20) DEFAULT 'qr' NOT NULL,
	"auth_creds" text,
	"webhook_url" text,
	"webhook_secret" varchar(255),
	"webhook_events" jsonb DEFAULT '["session.connected","session.disconnected","session.logged_out","message.received","message.status"]'::jsonb NOT NULL,
	"auto_reconnect" boolean DEFAULT true NOT NULL,
	"metadata" jsonb,
	"last_connected_at" timestamp with time zone,
	"last_disconnected_at" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wa_sessions_session_id_unique" UNIQUE("session_id")
);
--> statement-breakpoint
CREATE TABLE "wa_webhook_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"session_id" varchar(100) NOT NULL,
	"event_name" varchar(64) NOT NULL,
	"target_url" text NOT NULL,
	"payload" jsonb NOT NULL,
	"response_status" integer,
	"response_body" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"status" varchar(20) DEFAULT 'PENDING' NOT NULL,
	"next_retry_at" timestamp with time zone,
	"delivered_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "wa_auth_keys" ADD CONSTRAINT "wa_auth_keys_session_id_wa_sessions_session_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."wa_sessions"("session_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wa_messages" ADD CONSTRAINT "wa_messages_session_id_wa_sessions_session_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."wa_sessions"("session_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wa_webhook_deliveries" ADD CONSTRAINT "wa_webhook_deliveries_session_id_wa_sessions_session_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."wa_sessions"("session_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_wa_auth_keys_session_type" ON "wa_auth_keys" USING btree ("session_id","key_type");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_wa_messages_session_jid_id_from" ON "wa_messages" USING btree ("session_id","remote_jid","wa_message_id","from_me");--> statement-breakpoint
CREATE INDEX "idx_wa_messages_session_created" ON "wa_messages" USING btree ("session_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_wa_messages_external_ref" ON "wa_messages" USING btree ("external_ref");--> statement-breakpoint
CREATE INDEX "idx_wa_sessions_tenant_id" ON "wa_sessions" USING btree ("tenant_id");--> statement-breakpoint
CREATE INDEX "idx_wa_sessions_status" ON "wa_sessions" USING btree ("status");--> statement-breakpoint
CREATE INDEX "idx_wa_webhook_deliveries_session_created" ON "wa_webhook_deliveries" USING btree ("session_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_wa_webhook_deliveries_status_retry" ON "wa_webhook_deliveries" USING btree ("status","next_retry_at");