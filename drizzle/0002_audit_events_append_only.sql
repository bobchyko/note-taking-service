-- Makes audit_events append-only (ADR 0012). Written by hand: drizzle-kit cannot generate triggers.
--
-- A statement-level trigger also covers TRUNCATE, which row-level triggers do not, and rejects an
-- UPDATE or DELETE even when it matches no rows. This stops mistakes and injected SQL statements
-- that change rows. It does not stop the table's owner, who can drop the trigger or the table.
CREATE FUNCTION "reject_audit_event_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_events is append-only: % is not allowed', TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "audit_events_append_only"
  BEFORE UPDATE OR DELETE OR TRUNCATE ON "audit_events"
  FOR EACH STATEMENT EXECUTE FUNCTION "reject_audit_event_change"();
