CREATE TABLE "audit_seals" (
	"org_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"from_at" timestamp with time zone NOT NULL,
	"up_to" timestamp with time zone NOT NULL,
	"counts" jsonb NOT NULL,
	"sha256" text NOT NULL,
	"prev_sha256" text NOT NULL,
	"made_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "audit_seals_org_id_seq_pk" PRIMARY KEY("org_id","seq")
);
--> statement-breakpoint
CREATE TABLE "data_egress" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"purpose" text NOT NULL,
	"bytes" integer DEFAULT 0 NOT NULL,
	"sha256" text NOT NULL,
	"ok" boolean NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "audit_seals" ADD CONSTRAINT "audit_seals_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_egress" ADD CONSTRAINT "data_egress_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "data_egress_org_idx" ON "data_egress" USING btree ("org_id","at");--> statement-breakpoint
-- The wall between groups (docs/GOVERNANCE.md). The app signs in as the tables' owner, which these policies do not
-- hold, so nothing that runs today changes. Code that works for one group steps into the `coversight_tenant` role with
-- `cv.org` set (server/db/tenant.ts), and from then on Postgres itself hides every other group's rows.
DO $$ BEGIN
  CREATE ROLE coversight_tenant NOLOGIN;
EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
END $$;--> statement-breakpoint
GRANT coversight_tenant TO CURRENT_USER;--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO coversight_tenant;--> statement-breakpoint
CREATE OR REPLACE FUNCTION "cv_org"() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('cv.org', true), '')::uuid $$;--> statement-breakpoint
DO $$ DECLARE t text; BEGIN
  FOR t IN SELECT c.table_name FROM information_schema.columns c JOIN information_schema.tables b USING (table_schema, table_name)
    WHERE c.table_schema = 'public' AND c.column_name = 'org_id' AND b.table_type = 'BASE TABLE' ORDER BY 1
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY cv_tenant ON %I USING (org_id = cv_org()) WITH CHECK (org_id = cv_org())', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO coversight_tenant', t);
  END LOOP;
END $$;--> statement-breakpoint
ALTER TABLE "orgs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY cv_tenant ON "orgs" USING (id = cv_org());--> statement-breakpoint
GRANT SELECT ON "orgs" TO coversight_tenant;--> statement-breakpoint
ALTER TABLE "checkpoints" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY cv_tenant ON "checkpoints" USING (EXISTS (SELECT 1 FROM "test_windows" w WHERE w.id = window_id AND w.org_id = cv_org()));--> statement-breakpoint
GRANT SELECT, INSERT ON "checkpoints" TO coversight_tenant;--> statement-breakpoint
ALTER TABLE "notification_reads" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY cv_tenant ON "notification_reads" USING (EXISTS (SELECT 1 FROM "notifications" n WHERE n.id = notification_id AND n.org_id = cv_org()));--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "notification_reads" TO coversight_tenant;--> statement-breakpoint
ALTER TABLE "sso_providers" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
-- People: only those who belong to the group or did something in it, and never how they sign in.
ALTER TABLE "users" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY cv_tenant ON "users" USING (EXISTS (SELECT 1 FROM "memberships" m WHERE m.user_id = users.id AND m.org_id = cv_org()) OR EXISTS (SELECT 1 FROM "audit_log" a WHERE a.user_id = users.id AND a.org_id = cv_org()));--> statement-breakpoint
GRANT SELECT ("id", "name", "email", "email_verified", "image", "is_anonymous", "two_factor_enabled", "created_at", "updated_at") ON "users" TO coversight_tenant;--> statement-breakpoint
-- Inside the wall a sealed key or an invite's token cannot be read at all, even the group's own.
DO $$ DECLARE t text; cols text; BEGIN
  FOREACH t IN ARRAY ARRAY['toast_connections', 'staff_connections', 'invites'] LOOP
    EXECUTE format('REVOKE ALL ON %I FROM coversight_tenant', t);
    SELECT string_agg(format('%I', column_name), ', ') INTO cols FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = t AND column_name NOT IN ('client_id', 'secret_sealed', 'token_sealed', 'company_id', 'token_hash');
    EXECUTE format('GRANT SELECT (%s) ON %I TO coversight_tenant', cols, t);
  END LOOP;
END $$;--> statement-breakpoint
-- The history is written once. A row may lose its person when their account is deleted, and goes only with its group.
CREATE OR REPLACE FUNCTION "cv_history_locked"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- Deeper than one: the group (or the task) is being deleted and its rows go with it.
    IF pg_trigger_depth() > 1 THEN RETURN OLD; END IF;
    RAISE EXCEPTION '% rows are locked: the history is never deleted', TG_TABLE_NAME;
  END IF;
  IF to_jsonb(NEW) ->> 'user_id' IS NULL AND to_jsonb(NEW) - 'user_id' = to_jsonb(OLD) - 'user_id' THEN RETURN NEW; END IF;
  -- One key is a person's own open conversation, saved in place; every other decision is a new row.
  IF TG_TABLE_NAME = 'actions' AND to_jsonb(OLD) ->> 'key' = 'sous.thread' AND to_jsonb(NEW) - 'value' - 'at' - 'summary' = to_jsonb(OLD) - 'value' - 'at' - 'summary' THEN RETURN NEW; END IF;
  RAISE EXCEPTION '% rows are locked: write a new row instead', TG_TABLE_NAME;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "audit_log_locked" BEFORE UPDATE OR DELETE ON "audit_log" FOR EACH ROW EXECUTE FUNCTION "cv_history_locked"();--> statement-breakpoint
CREATE TRIGGER "actions_locked" BEFORE UPDATE OR DELETE ON "actions" FOR EACH ROW EXECUTE FUNCTION "cv_history_locked"();--> statement-breakpoint
CREATE TRIGGER "task_events_locked" BEFORE UPDATE OR DELETE ON "task_events" FOR EACH ROW EXECUTE FUNCTION "cv_history_locked"();--> statement-breakpoint
CREATE TRIGGER "audit_seals_locked" BEFORE UPDATE OR DELETE ON "audit_seals" FOR EACH ROW EXECUTE FUNCTION "cv_history_locked"();--> statement-breakpoint
-- Kept for a set time, so the cleanup may delete an old one, but nobody may change one.
CREATE TRIGGER "security_events_locked" BEFORE UPDATE ON "security_events" FOR EACH ROW EXECUTE FUNCTION "cv_history_locked"();--> statement-breakpoint
CREATE TRIGGER "data_egress_locked" BEFORE UPDATE ON "data_egress" FOR EACH ROW EXECUTE FUNCTION "cv_history_locked"();
