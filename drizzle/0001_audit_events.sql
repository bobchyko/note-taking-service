CREATE TABLE "audit_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"team_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"action" text NOT NULL,
	"outcome" text NOT NULL,
	"note_id" uuid,
	"note_ids" uuid[],
	"note_visibility" text,
	"changed_fields" text[],
	"created_at" timestamp (3) with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "audit_events_outcome_valid" CHECK ("audit_events"."outcome" in ('allowed', 'denied')),
	CONSTRAINT "audit_events_visibility_valid" CHECK ("audit_events"."note_visibility" in ('private', 'team')),
	CONSTRAINT "audit_events_note_has_visibility" CHECK (("audit_events"."note_id" is null) = ("audit_events"."note_visibility" is null))
);
--> statement-breakpoint
CREATE INDEX "audit_events_team_created_idx" ON "audit_events" USING btree ("team_id","created_at" DESC NULLS FIRST,"id" DESC NULLS FIRST);