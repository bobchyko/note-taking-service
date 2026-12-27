CREATE TABLE "note_versions" (
	"note_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"visibility" text NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "note_versions_pkey" PRIMARY KEY("note_id","version"),
	CONSTRAINT "note_versions_visibility_valid" CHECK ("note_versions"."visibility" in ('private', 'team')),
	CONSTRAINT "note_versions_version_positive" CHECK ("note_versions"."version" >= 1)
);
--> statement-breakpoint
ALTER TABLE "note_versions" ADD CONSTRAINT "note_versions_note_id_notes_id_fk" FOREIGN KEY ("note_id") REFERENCES "public"."notes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "note_versions" ADD CONSTRAINT "note_versions_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- Written by hand (ADR 0013): gives every existing note its current version, so that it can be
-- restored after the next edit. What the note said before was never stored, so the history of these
-- notes starts here. The audit log knows who made the last change, if it happened after the log was
-- introduced (ADR 0012). For older changes nobody knows, so the author is credited.
INSERT INTO "note_versions" ("note_id", "version", "title", "body", "visibility", "created_by", "created_at")
SELECT "id", "version", "title", "body", "visibility",
	coalesce(
		(SELECT "actor_id" FROM "audit_events"
			WHERE "audit_events"."note_id" = "notes"."id" AND "outcome" = 'allowed'
				AND "action" IN ('note.create', 'note.update', 'note.share', 'note.unshare')
			ORDER BY "audit_events"."created_at" DESC LIMIT 1),
		"author_id"
	),
	"updated_at"
FROM "notes";
