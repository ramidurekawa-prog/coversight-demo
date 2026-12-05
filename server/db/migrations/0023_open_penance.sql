CREATE TABLE "forecast_issues" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"room_id" text NOT NULL,
	"target_day" date NOT NULL,
	"issue_day" date NOT NULL,
	"issued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"data_through" date NOT NULL,
	"horizon" integer NOT NULL,
	"source" text NOT NULL,
	"engine" text NOT NULL,
	"model" text NOT NULL,
	"special" boolean DEFAULT false NOT NULL,
	"covers" double precision,
	"covers_low" double precision,
	"covers_high" double precision,
	"covers_calibrated" boolean DEFAULT false NOT NULL,
	"net" double precision,
	"net_low" double precision,
	"net_high" double precision,
	"net_calibrated" boolean DEFAULT false NOT NULL,
	"inputs_hash" text NOT NULL,
	"actual_covers" double precision,
	"actual_net" double precision,
	"covers_error" double precision,
	"net_error" double precision,
	"covers_inside" boolean,
	"net_inside" boolean,
	"scored_at" timestamp with time zone,
	CONSTRAINT "forecast_issues_once" UNIQUE("org_id","room_id","target_day","issue_day")
);
--> statement-breakpoint
ALTER TABLE "forecast_issues" ADD CONSTRAINT "forecast_issues_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "forecast_issues_room_idx" ON "forecast_issues" USING btree ("org_id","room_id","horizon","target_day");