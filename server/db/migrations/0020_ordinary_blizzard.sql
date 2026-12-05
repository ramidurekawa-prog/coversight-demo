CREATE TABLE "ingest_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"room_id" text,
	"lane" text NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"days" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"counts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"rejected" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"user_id" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "raw_payloads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"room_id" text NOT NULL,
	"source" text NOT NULL,
	"kind" text NOT NULL,
	"day" text,
	"sha256" text NOT NULL,
	"content_type" text DEFAULT 'application/json' NOT NULL,
	"bytes" integer NOT NULL,
	"body" "bytea" NOT NULL,
	"run_id" uuid,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "raw_payloads_org_sha" UNIQUE NULLS NOT DISTINCT("org_id","room_id","source","kind","day","sha256")
);
--> statement-breakpoint
CREATE TABLE "std_checks" (
	"org_id" uuid NOT NULL,
	"room_id" text NOT NULL,
	"source" text NOT NULL,
	"day" text NOT NULL,
	"revision" integer NOT NULL,
	"check_id" text NOT NULL,
	"opened_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"paid_at" timestamp with time zone,
	"channel" text NOT NULL,
	"dining_option" text,
	"guests" integer,
	"net_cents" integer NOT NULL,
	"tax_cents" integer NOT NULL,
	"tips_cents" integer NOT NULL,
	"discount_cents" integer NOT NULL,
	"void_cents" integer NOT NULL,
	"comp_cents" integer NOT NULL,
	"voided" boolean DEFAULT false NOT NULL,
	"server_ref" text,
	"table_ref" text,
	CONSTRAINT "std_checks_org_id_room_id_source_day_revision_check_id_pk" PRIMARY KEY("org_id","room_id","source","day","revision","check_id")
);
--> statement-breakpoint
CREATE TABLE "std_count_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"room_id" text NOT NULL,
	"input_id" uuid,
	"day" text,
	"item" text NOT NULL,
	"unit" text,
	"on_hand" double precision NOT NULL,
	"opening" double precision,
	"received" double precision,
	"expected" double precision,
	"unit_cents" integer,
	"current" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "std_days" (
	"org_id" uuid NOT NULL,
	"room_id" text NOT NULL,
	"source" text NOT NULL,
	"day" text NOT NULL,
	"revision" integer NOT NULL,
	"version" text NOT NULL,
	"sha256" text NOT NULL,
	"raw_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"totals" jsonb NOT NULL,
	"gaps" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"people" jsonb,
	"run_id" uuid,
	"built_at" timestamp with time zone DEFAULT now() NOT NULL,
	"checked_at" timestamp with time zone,
	CONSTRAINT "std_days_org_id_room_id_source_day_revision_pk" PRIMARY KEY("org_id","room_id","source","day","revision")
);
--> statement-breakpoint
CREATE TABLE "std_invoice_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"room_id" text NOT NULL,
	"source" text NOT NULL,
	"input_id" uuid,
	"raw_id" uuid,
	"day" text,
	"invoice_ref" text,
	"vendor" text,
	"item" text NOT NULL,
	"unit" text,
	"billed_qty" double precision NOT NULL,
	"received_qty" double precision,
	"unit_cents" integer NOT NULL,
	"total_cents" integer NOT NULL,
	"fingerprint" text NOT NULL,
	"current" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "std_lines" (
	"org_id" uuid NOT NULL,
	"room_id" text NOT NULL,
	"source" text NOT NULL,
	"day" text NOT NULL,
	"revision" integer NOT NULL,
	"check_id" text NOT NULL,
	"line_no" integer NOT NULL,
	"name" text NOT NULL,
	"category" text,
	"menu_group" text,
	"qty" double precision NOT NULL,
	"net_cents" integer NOT NULL,
	"gross_cents" integer,
	"voided" boolean DEFAULT false NOT NULL,
	"ordered_at" timestamp with time zone,
	"sent_at" timestamp with time zone,
	"modifiers" jsonb,
	CONSTRAINT "std_lines_org_id_room_id_source_day_revision_check_id_line_no_pk" PRIMARY KEY("org_id","room_id","source","day","revision","check_id","line_no")
);
--> statement-breakpoint
CREATE TABLE "std_payments" (
	"org_id" uuid NOT NULL,
	"room_id" text NOT NULL,
	"source" text NOT NULL,
	"day" text NOT NULL,
	"revision" integer NOT NULL,
	"check_id" text NOT NULL,
	"payment_id" text NOT NULL,
	"paid_at" timestamp with time zone,
	"refund_cents" integer DEFAULT 0 NOT NULL,
	"refunded_at" timestamp with time zone,
	CONSTRAINT "std_payments_org_id_room_id_source_day_revision_check_id_payment_id_pk" PRIMARY KEY("org_id","room_id","source","day","revision","check_id","payment_id")
);
--> statement-breakpoint
CREATE TABLE "std_shifts" (
	"org_id" uuid NOT NULL,
	"room_id" text NOT NULL,
	"source" text NOT NULL,
	"day" text NOT NULL,
	"revision" integer NOT NULL,
	"kind" text NOT NULL,
	"shift_no" integer NOT NULL,
	"employee_ref" text,
	"role" text,
	"start_at" timestamp with time zone,
	"end_at" timestamp with time zone,
	"hours" double precision DEFAULT 0 NOT NULL,
	"regular_hours" double precision,
	"overtime_hours" double precision,
	"rate_cents" integer,
	"wage_cents" integer,
	CONSTRAINT "std_shifts_org_id_room_id_source_day_revision_kind_shift_no_pk" PRIMARY KEY("org_id","room_id","source","day","revision","kind","shift_no")
);
--> statement-breakpoint
ALTER TABLE "test_windows" ADD COLUMN "calc_version" text;--> statement-breakpoint
ALTER TABLE "test_windows" ADD COLUMN "data_revisions" jsonb;--> statement-breakpoint
ALTER TABLE "ingest_runs" ADD CONSTRAINT "ingest_runs_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ingest_runs" ADD CONSTRAINT "ingest_runs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "raw_payloads" ADD CONSTRAINT "raw_payloads_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "raw_payloads" ADD CONSTRAINT "raw_payloads_run_id_ingest_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."ingest_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "std_checks" ADD CONSTRAINT "std_checks_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "std_count_lines" ADD CONSTRAINT "std_count_lines_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "std_count_lines" ADD CONSTRAINT "std_count_lines_input_id_inputs_id_fk" FOREIGN KEY ("input_id") REFERENCES "public"."inputs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "std_days" ADD CONSTRAINT "std_days_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "std_days" ADD CONSTRAINT "std_days_run_id_ingest_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."ingest_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "std_invoice_lines" ADD CONSTRAINT "std_invoice_lines_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "std_invoice_lines" ADD CONSTRAINT "std_invoice_lines_input_id_inputs_id_fk" FOREIGN KEY ("input_id") REFERENCES "public"."inputs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "std_invoice_lines" ADD CONSTRAINT "std_invoice_lines_raw_id_raw_payloads_id_fk" FOREIGN KEY ("raw_id") REFERENCES "public"."raw_payloads"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "std_lines" ADD CONSTRAINT "std_lines_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "std_payments" ADD CONSTRAINT "std_payments_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "std_shifts" ADD CONSTRAINT "std_shifts_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ingest_runs_org_idx" ON "ingest_runs" USING btree ("org_id","started_at");--> statement-breakpoint
CREATE INDEX "raw_payloads_org_day_idx" ON "raw_payloads" USING btree ("org_id","room_id","day");--> statement-breakpoint
CREATE INDEX "std_count_lines_org_item_idx" ON "std_count_lines" USING btree ("org_id","room_id","item");--> statement-breakpoint
CREATE INDEX "std_invoice_lines_org_item_idx" ON "std_invoice_lines" USING btree ("org_id","room_id","item");--> statement-breakpoint
CREATE INDEX "std_invoice_lines_fp_idx" ON "std_invoice_lines" USING btree ("org_id","room_id","fingerprint");--> statement-breakpoint
CREATE INDEX "std_lines_name_idx" ON "std_lines" USING btree ("org_id","room_id","name");