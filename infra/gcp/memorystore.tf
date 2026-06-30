# ──────────────────────────────────────────────────────────────────────────────
# Memorystore for Redis 7 — backs OTP storage, refresh-token families,
# rate-limit token buckets, and the BullMQ job queue.
# ──────────────────────────────────────────────────────────────────────────────

variable "redis_tier" {
  type        = string
  default     = "STANDARD_HA" # HA with automatic failover
  description = "Memorystore service tier"
}

variable "redis_memory_size_gb" {
  type        = number
  default     = 1
  description = "Redis capacity in GiB"
}

resource "google_redis_instance" "bls_redis" {
  name               = "bls-redis"
  project            = var.project_id
  region             = var.region
  tier               = var.redis_tier
  memory_size_gb     = var.redis_memory_size_gb
  redis_version      = "REDIS_7_0"
  display_name       = "BLS Redis (OTP/tokens/buckets/BullMQ)"
  authorized_network = var.authorized_network != "" ? var.authorized_network : null

  # Require AUTH + in-transit encryption.
  auth_enabled            = true
  transit_encryption_mode = "SERVER_AUTHENTICATION"

  # BullMQ requires keyspace persistence semantics; enable durable RDB snapshots.
  persistence_config {
    persistence_mode    = "RDB"
    rdb_snapshot_period = "ONE_HOUR"
  }

  maintenance_policy {
    weekly_maintenance_window {
      day = "SUNDAY"
      start_time {
        hours   = 19 # 00:30 Asia/Kolkata
        minutes = 0
      }
    }
  }
}

output "redis_host" {
  value = google_redis_instance.bls_redis.host
}

output "redis_port" {
  value = google_redis_instance.bls_redis.port
}
