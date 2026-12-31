ALTER TABLE "wa_api_keys" ADD COLUMN "owner" varchar(150);--> statement-breakpoint
ALTER TABLE "wa_api_keys" ADD COLUMN "description" text;--> statement-breakpoint
ALTER TABLE "wa_api_keys" ADD COLUMN "tenant_scope" varchar(100);