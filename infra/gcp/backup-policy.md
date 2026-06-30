# Cloud SQL Backup & Point-in-Time Recovery Policy

This document records how BLS satisfies **Requirement 22.2** (database backup at
least once every 24 hours) and **Requirement 22.3** (point-in-time recovery
capability) using Cloud SQL **managed** features — no self-managed WAL archiving
on a VM.

## Configuration (see `cloud-sql.tf`)

The `google_sql_database_instance.bls_postgres` resource sets:

| Setting | Value | Requirement |
| --- | --- | --- |
| `backup_configuration.enabled` | `true` | 22.2 |
| `backup_configuration.start_time` | `18:30` UTC (= 00:00 Asia/Kolkata) | 22.2 |
| `point_in_time_recovery_enabled` | `true` | 22.3 |
| `transaction_log_retention_days` | `7` | 22.3 |
| `backup_retention_settings.retained_backups` | `30` | 22.2 |
| `availability_type` | `REGIONAL` (HA standby) | resilience |

## What this gives us

- **Daily automated backups.** Cloud SQL takes an automated backup every 24 hours
  at the configured `start_time`, retaining the most recent 30 backups. This
  exceeds the "at least every 24 hours" requirement.
- **Point-in-time recovery.** With PITR enabled, Cloud SQL continuously archives
  write-ahead logs (WAL). Recovery to any timestamp within the
  `transaction_log_retention_days` window is possible by cloning the instance to
  a target time.

## Recovery procedure (summary)

1. Identify the target recovery timestamp (UTC).
2. Clone the instance to that point in time:
   ```bash
   gcloud sql instances clone bls-postgres bls-postgres-restore \
     --point-in-time "2025-01-15T09:30:00.000Z"
   ```
3. Validate the restored clone, then cut traffic over by updating the
   `DATABASE_URL` secret and redeploying the Cloud Run service.

A full, step-by-step restore runbook with verification steps is added later in
`restore-runbook.md` (task 30.2). This file documents the **policy and settings**
that make recovery possible.

## Verification

A configuration smoke test (task 30.2) asserts that `backup_configuration.enabled`
and `point_in_time_recovery_enabled` are present and `true` in `cloud-sql.tf`,
so the guarantees cannot silently regress.
