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
-- notes starts here. The author is credited because nobody knows who made the last edit.
INSERT INTO "note_versions" ("note_id", "version", "title", "body", "visibility", "created_by", "created_at")
SELECT "id", "version", "title", "body", "visibility", "author_id", "updated_at" FROM "notes";
