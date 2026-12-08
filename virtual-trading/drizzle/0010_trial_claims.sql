CREATE TABLE "trial_claims" (
	"email_hash" text PRIMARY KEY NOT NULL,
	"user_id" text,
	"claimed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "trial_claims" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "chart_layouts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "payments" DROP CONSTRAINT "payments_status_check";--> statement-breakpoint
CREATE INDEX "trial_claims_user_idx" ON "trial_claims" USING btree ("user_id") WHERE "trial_claims"."user_id" is not null;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_status_check" CHECK ("payments"."status" IN ('created', 'paid', 'failed', 'refunded'));
--> statement-breakpoint
-- Supabase's API roles get nothing on the new table (scripts/supabase-lockdown.sql
-- does the same for every table); local Postgres has no such roles.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON "trial_claims" FROM anon, authenticated;
  END IF;
END $$;
