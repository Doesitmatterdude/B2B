# ──────────────────────────────────────────────────────────────────────────────
# GCP Secret Manager wiring.
#
# No secret VALUES live in source or tfvars. This file:
#   1. Stores the generated Cloud SQL app-role password + the composed
#      DATABASE_URL / REDIS_URL connection strings (generated, never hand-typed).
#   2. Declares empty secret CONTAINERS for the application secrets the operator
#      supplies out of band (JWT, CSRF, WhatsApp, SMS, VAPID) — see DEPLOY.md for
#      the `gcloud secrets versions add` commands.
#   3. Grants the Cloud Run runtime service account read access to every secret.
#
# Secret names match the `secretKeyRef` entries in cloud-run.api.yaml.
# ──────────────────────────────────────────────────────────────────────────────

locals {
  # DATABASE_URL using the Cloud SQL connector unix socket (the Cloud Run service
  # mounts run.googleapis.com/cloudsql-instances = <connection_name>).
  database_url = format(
    "postgresql://bls_app:%s@localhost/%s?host=/cloudsql/%s&schema=public",
    random_password.bls_app.result,
    google_sql_database.bls.name,
    google_sql_database_instance.bls_postgres.connection_name,
  )

  # REDIS_URL with AUTH + in-transit encryption (Memorystore "default" user).
  redis_url = format(
    "rediss://default:%s@%s:%d",
    google_redis_instance.bls_redis.auth_string,
    google_redis_instance.bls_redis.host,
    google_redis_instance.bls_redis.port,
  )

  # Secret containers the OPERATOR populates with versions out of band.
  externally_populated_secrets = [
    "bls-jwt-access-secret",
    "bls-jwt-refresh-secret",
    "bls-csrf-secret",
    "bls-whatsapp-access-token",
    "bls-sms-api-key",
    "bls-vapid-public-key",
    "bls-vapid-private-key",
  ]

  # All secret ids the runtime SA must be able to read.
  all_secret_ids = concat(
    [
      google_secret_manager_secret.database_url.secret_id,
      google_secret_manager_secret.redis_url.secret_id,
      google_secret_manager_secret.app_db_password.secret_id,
    ],
    [for s in google_secret_manager_secret.app : s.secret_id],
  )
}

# ── Terraform-managed secret values (generated, not from source) ──────────────
resource "google_secret_manager_secret" "app_db_password" {
  project   = var.project_id
  secret_id = "bls-app-db-password"
  replication {
    auto {}
  }
  depends_on = [google_project_service.required]
}

resource "google_secret_manager_secret_version" "app_db_password" {
  secret      = google_secret_manager_secret.app_db_password.id
  secret_data = random_password.bls_app.result
}

resource "google_secret_manager_secret" "database_url" {
  project   = var.project_id
  secret_id = "bls-database-url"
  replication {
    auto {}
  }
  depends_on = [google_project_service.required]
}

resource "google_secret_manager_secret_version" "database_url" {
  secret      = google_secret_manager_secret.database_url.id
  secret_data = local.database_url
}

resource "google_secret_manager_secret" "redis_url" {
  project   = var.project_id
  secret_id = "bls-redis-url"
  replication {
    auto {}
  }
  depends_on = [google_project_service.required]
}

resource "google_secret_manager_secret_version" "redis_url" {
  secret      = google_secret_manager_secret.redis_url.id
  secret_data = local.redis_url
}

# ── Empty containers for operator-supplied secrets ────────────────────────────
resource "google_secret_manager_secret" "app" {
  for_each  = toset(local.externally_populated_secrets)
  project   = var.project_id
  secret_id = each.value
  replication {
    auto {}
  }
  depends_on = [google_project_service.required]
}

# ── Grant the Cloud Run runtime SA read access to every secret ────────────────
resource "google_secret_manager_secret_iam_member" "runtime_accessor" {
  for_each  = toset(local.all_secret_ids)
  project   = var.project_id
  secret_id = each.value
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.bls_media_sa.email}"
}
