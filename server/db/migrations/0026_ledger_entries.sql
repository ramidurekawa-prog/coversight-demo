CREATE TABLE "ledger_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"period" text NOT NULL,
	"kind" text NOT NULL,
	"line" integer NOT NULL,
	"window_id" uuid,
	"source_period" text,
	"cents" integer NOT NULL,
	"label" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ledger_entries_invoice_line" UNIQUE("invoice_id","line")
);
--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_invoice_id_invoices_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."invoices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ledger_entries_credit_once" ON "ledger_entries" USING btree ("window_id","source_period") WHERE "ledger_entries"."kind" = 'credit';--> statement-breakpoint
CREATE INDEX "ledger_entries_org_idx" ON "ledger_entries" USING btree ("org_id","period");--> statement-breakpoint
CREATE OR REPLACE FUNCTION "ledger_entries_locked"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'ledger_entries rows are locked: a correction is a new entry on a later invoice';
END;
$$;--> statement-breakpoint
CREATE TRIGGER "ledger_entries_no_update" BEFORE UPDATE ON "ledger_entries" FOR EACH ROW EXECUTE FUNCTION "ledger_entries_locked"();--> statement-breakpoint
INSERT INTO "ledger_entries" ("org_id", "invoice_id", "period", "kind", "line", "window_id", "source_period", "cents", "label", "created_at")
SELECT i."org_id", i."id", i."period", x.e->>'kind', (x.ord - 1)::int,
  CASE WHEN x.e->>'windowId' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (x.e->>'windowId')::uuid END,
  COALESCE(x.e->>'sourcePeriod', substring(x.e->>'label' from 'of ([0-9]{4}-[0-9]{2}) returned')),
  (x.e->>'cents')::int, COALESCE(x.e->>'label', ''), COALESCE(i."finalized_at", i."updated_at")
FROM "invoices" i, jsonb_array_elements(i."lines") WITH ORDINALITY AS x(e, ord)
WHERE i."status" = 'final'
ON CONFLICT DO NOTHING;
