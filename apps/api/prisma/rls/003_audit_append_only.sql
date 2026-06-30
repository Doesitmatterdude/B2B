-- apps/api/prisma/rls/003_audit_append_only.sql
--
-- Append-only enforcement for the immutable Audit_Log (Requirement 20.2).
--
-- The Audit_Log must be permanently append-only: a record may be INSERTed (and
-- SELECTed by an Admin) but never UPDATEd or DELETEd. We enforce this with TWO
-- independent, defense-in-depth mechanisms so the guarantee holds even if a
-- future migration alters table privileges:
--
--   1. A BEFORE UPDATE OR DELETE trigger that RAISES an exception, so any
--      modification attempt fails loudly with a stable SQLSTATE/message.
--   2. REVOKE UPDATE, DELETE on "AuditLog" from the application connection role,
--      so the privilege is not even granted to the role the API connects as.
--
-- Applied by infra/scripts/migrate.sh AFTER the RLS enable (001) and policies
-- (002) — the *.sql files are applied in lexical order. Idempotent: the trigger
-- is dropped before (re)creation and the REVOKEs are safe to re-run.

-- ── 1. BEFORE UPDATE OR DELETE trigger raising an exception ──────────────────

CREATE OR REPLACE FUNCTION bls_audit_log_append_only()
  RETURNS trigger
  LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'AuditLog is append-only: % is not permitted', TG_OP
    USING ERRCODE = 'check_violation';
END;
$$;

DROP TRIGGER IF EXISTS audit_log_append_only ON "AuditLog";
CREATE TRIGGER audit_log_append_only
  BEFORE UPDATE OR DELETE ON "AuditLog"
  FOR EACH ROW
  EXECUTE FUNCTION bls_audit_log_append_only();

-- ── 2. Revoke UPDATE/DELETE from the application role ────────────────────────
--
-- The application connects as a non-superuser role (FORCE ROW LEVEL SECURITY in
-- 001 already requires this). We grant only INSERT + SELECT on "AuditLog" and
-- revoke UPDATE + DELETE. The role name is taken from the current connection
-- role at migration time (the same role the API uses), so this works for the
-- docker-compose `bls` role and the Cloud SQL application role alike without
-- hard-coding a name.

DO $$
DECLARE
  app_role text := current_user;
BEGIN
  EXECUTE format('REVOKE UPDATE, DELETE ON "AuditLog" FROM %I', app_role);
  EXECUTE format('GRANT INSERT, SELECT ON "AuditLog" TO %I', app_role);
END;
$$;
