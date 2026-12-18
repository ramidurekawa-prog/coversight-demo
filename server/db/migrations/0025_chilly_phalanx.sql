CREATE TABLE "test_results" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"window_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"cause" text NOT NULL,
	"status" text NOT NULL,
	"verdict" text,
	"reason" text,
	"method" text,
	"booked_cents" integer DEFAULT 0 NOT NULL,
	"low_cents" integer,
	"point_cents" integer,
	"calc_version" text,
	"data_revisions" jsonb,
	"evidence" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "test_results_window_version" UNIQUE("window_id","version")
);
--> statement-breakpoint
ALTER TABLE "test_results" ADD CONSTRAINT "test_results_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "test_results" ADD CONSTRAINT "test_results_window_id_test_windows_id_fk" FOREIGN KEY ("window_id") REFERENCES "public"."test_windows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "test_results_org_idx" ON "test_results" USING btree ("org_id","created_at");--> statement-breakpoint
CREATE OR REPLACE FUNCTION "test_results_locked"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'test_results rows are locked: write a new version instead';
END;
$$;--> statement-breakpoint
CREATE TRIGGER "test_results_no_update" BEFORE UPDATE ON "test_results" FOR EACH ROW EXECUTE FUNCTION "test_results_locked"();
