# ──────────────────────────────────────────────────────────────────────────────
# Cloud SQL for PostgreSQL 15 — BLS production data tier.
# Managed automated DAILY backups + point-in-time recovery (PITR) directly
# satisfy Requirements 22.2 (backup at least every 24h) and 22.3 (PITR).
# ──────────────────────────────────────────────────────────────────────────────

variable "project_id" {
  type        = string
  description = "GCP project id"
}

variable "region" {
  type        = string
  default     = "asia-south1" # Mumbai — close to Asia/Kolkata operations
  description = "GCP region"
}

variable "db_tier" {
  type        = string
  default     = "db-custom-2-7680"
  description = "Cloud SQL machine tier"
}

variable "authorized_network" {
  type        = string
  default     = ""
  description = "Optional VPC self-link for private IP connectivity"
}

resource "google_sql_database_instance" "bls_postgres" {
  name             = "bls-postgres"
  project          = var.project_id
  region           = var.region
  database_version = "POSTGRES_15"

  # Protect against accidental destruction of the production data tier.
  deletion_protection = true

  settings {
    tier              = var.db_tier
    availability_type = "REGIONAL" # high availability (synchronous standby)
    disk_type         = "PD_SSD"
    disk_size         = 50
    disk_autoresize   = true

    # ── Backups + PITR (Req 22.2, 22.3) ──────────────────────────────────────
    backup_configuration {
      enabled                        = true
      start_time                     = "18:30" # 00:00 Asia/Kolkata (UTC+5:30)
      location                       = var.region
      point_in_time_recovery_enabled = true # PITR via WAL archiving (Req 22.3)
      transaction_log_retention_days = 7

      backup_retention_settings {
        retained_backups = 30 # >= 24h cadence retained for a month (Req 22.2)
        retention_unit   = "COUNT"
      }
    }

    ip_configuration {
      ipv4_enabled    = false
      private_network = var.authorized_network != "" ? var.authorized_network : null
      require_ssl     = true
    }

    database_flags {
      name  = "log_min_duration_statement"
      value = "500"
    }

    # Required so RLS row_security cannot be bypassed by the app role.
    database_flags {
      name  = "cloudsql.iam_authentication"
      value = "on"
    }

    maintenance_window {
      day          = 7 # Sunday
      hour         = 19 # 00:30 Asia/Kolkata
      update_track = "stable"
    }
  }
}

resource "google_sql_database" "bls" {
  name     = "bls"
  project  = var.project_id
  instance = google_sql_database_instance.bls_postgres.name
}

# Application DB role. RLS is FORCED for this role in migrations so policies always apply.
resource "google_sql_user" "bls_app" {
  name     = "bls_app"
  project  = var.project_id
  instance = google_sql_database_instance.bls_postgres.name
  password = var.app_db_password
}

variable "app_db_password" {
  type        = string
  sensitive   = true
  description = "Password for the bls_app role (store in Secret Manager)"
}

output "instance_connection_name" {
  value       = google_sql_database_instance.bls_postgres.connection_name
  description = "Used by the Cloud SQL connector from Cloud Run"
}
