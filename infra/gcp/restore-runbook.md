# Cloud SQL Backup & Restore Runbook (BLS)

Step-by-step procedure for restoring the BLS production database (`bls` on the
`bls-postgres` Cloud SQL for PostgreSQL 15 instance) from a **managed automated
backup** or via **point-in-time recovery (PITR)**. This runbook is the operator
companion to the backup configuration declared in
[`cloud-sql.tf`](./cloud-sql.tf) and satisfies Requirements 22.2 (backup at least
every 24h) and 22.3 (point-in-time recovery).

> All operations assume `gcloud` is authenticated against the production project
> and that `PROJECT_ID`, `REGION`, and `INSTANCE=bls-postgres` are exported.

## 0. Backup configuration at a glance

The instance is configured (in `cloud-sql.tf`) with:

- `backup_configuration.enabled = true` — managed automated backups.
- `start_time = "18:30"` UTC (00:00 Asia/Kolkata) — daily cadence (≥ every 24h).
- `point_in_time_recovery_enabled = true` — WAL archiving for PITR.
- `transaction_log_retention_days = 7` — PITR window of 7 days.
- `backup_retention_settings.retained_backups = 30` — 30 daily backups retained.

These are managed by Cloud SQL; no self-managed WAL on a VM is required.

## 1. Declare the incident & freeze writes

1. Page the on-call operator; open an incident channel.
2. If the app tier is still serving, scale Cloud Run to 0 (or enable maintenance
   mode) to stop further writes:
   ```bash
   gcloud run services update bls-api --project "$PROJECT_ID" --region "$REGION" --min-instances=0 --max-instances=0
   ```
3. Capture the target recovery objective: either a specific **backup id** or a
   precise **UTC timestamp** to recover to (PITR).

## 2A. Restore from a managed automated backup

1. List available automated backups (most recent first):
   ```bash
   gcloud sql backups list --instance "$INSTANCE" --project "$PROJECT_ID"
   ```
2. Identify the `ID` of the backup to restore.
3. Restore **into a new instance** (preferred — never overwrite the source until
   the restore is validated):
   ```bash
   gcloud sql instances clone "$INSTANCE" "${INSTANCE}-restore" \
     --project "$PROJECT_ID"   # for PITR clone; for a specific backup use restore-backup below
   gcloud sql backups restore <BACKUP_ID> \
     --restore-instance "${INSTANCE}-restore" --project "$PROJECT_ID"
   ```
4. Skip to **Section 3 (Validate)**.

## 2B. Point-in-time recovery (PITR) to a precise timestamp

PITR recovers to any instant within the `transaction_log_retention_days` window
(7 days) using the daily base backup plus archived transaction logs.

1. Choose the recovery timestamp in **RFC 3339 UTC**, e.g. `2026-06-30T11:45:00Z`
   (just before the incident).
2. Clone the source instance to a new instance pinned to that instant:
   ```bash
   gcloud sql instances clone "$INSTANCE" "${INSTANCE}-pitr" \
     --point-in-time "2026-06-30T11:45:00Z" \
     --project "$PROJECT_ID"
   ```
3. Skip to **Section 3 (Validate)**.

## 3. Validate the restored instance

1. Connect to the restored instance as the `bls_app` role and confirm RLS is
   still forced (policies and triggers ship with migrations, so they are present
   in any restore):
   ```bash
   gcloud sql connect "${INSTANCE}-restore" --user=bls_app --project "$PROJECT_ID"
   ```
2. Spot-check row counts and the latest `LotStatusHistory` / `AuditLog` rows
   against the recovery objective; confirm the most recent expected writes are
   present and post-incident writes are absent.
3. Verify the append-only `AuditLog` trigger is intact (an UPDATE must fail):
   ```sql
   -- expected: ERROR  AuditLog is append-only: UPDATE is not permitted
   UPDATE "AuditLog" SET action = 'TAMPER' WHERE id = (SELECT id FROM "AuditLog" LIMIT 1);
   ```

## 4. Cut over

1. Point the app at the restored instance: update the `DATABASE_URL` secret /
   Cloud SQL connection name to `${INSTANCE}-restore` (or promote it).
2. Run pending migrations if the restore predates a schema change:
   ```bash
   pnpm --filter @bls/api prisma:migrate
   ```
3. Scale Cloud Run back up:
   ```bash
   gcloud run services update bls-api --project "$PROJECT_ID" --region "$REGION" --min-instances=1 --max-instances=10
   ```
4. Smoke-test auth, a Stage 1 count submission, and a sync round-trip.

## 5. Post-incident

1. Keep the original (damaged) instance untouched for forensics until the
   restore is confirmed healthy, then decommission per data-retention policy.
2. Record the actual RTO/RPO achieved and file follow-up actions.

## Drill cadence

Run this restore drill at least quarterly against a throwaway clone to keep the
RTO/RPO numbers honest and the runbook current.
