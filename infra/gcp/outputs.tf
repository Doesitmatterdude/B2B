# ──────────────────────────────────────────────────────────────────────────────
# Outputs consumed by the deploy tooling (infra/scripts/deploy.sh) and the
# operator runbook (DEPLOY.md). None of these are secret.
# ──────────────────────────────────────────────────────────────────────────────

output "instance_connection_name" {
  value       = google_sql_database_instance.bls_postgres.connection_name
  description = "Cloud SQL connection name (PROJECT:REGION:INSTANCE) for the connector / Auth Proxy"
}

output "instance_private_ip" {
  value       = google_sql_database_instance.bls_postgres.private_ip_address
  description = "Cloud SQL private IP address"
}

output "database_name" {
  value       = google_sql_database.bls.name
  description = "Application database name"
}

output "redis_host" {
  value       = google_redis_instance.bls_redis.host
  description = "Memorystore Redis host"
}

output "redis_port" {
  value       = google_redis_instance.bls_redis.port
  description = "Memorystore Redis port"
}

output "media_bucket" {
  value       = google_storage_bucket.bls_media.name
  description = "Private media bucket name"
}

output "media_service_account" {
  value       = google_service_account.bls_media_sa.email
  description = "Service account that signs media URLs and runs the Cloud Run service"
}
