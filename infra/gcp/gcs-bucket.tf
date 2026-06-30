# ──────────────────────────────────────────────────────────────────────────────
# Private GCS bucket for media (photos + signatures).
# Access is ONLY via time-limited signed URLs (Requirement 21); the bucket itself
# is never publicly readable.
# ──────────────────────────────────────────────────────────────────────────────

variable "media_bucket_name" {
  type        = string
  description = "Globally-unique name for the media bucket, e.g. bls-media-prod"
}

resource "google_storage_bucket" "bls_media" {
  name                        = var.media_bucket_name
  project                     = var.project_id
  location                    = var.region
  storage_class               = "STANDARD"
  force_destroy               = false
  uniform_bucket_level_access = true # IAM only; disables per-object ACLs

  # Block ALL public access — media reachable only through signed URLs.
  public_access_prevention = "enforced"

  versioning {
    enabled = true
  }

  cors {
    origin          = var.media_cors_origins
    method          = ["GET", "PUT", "POST", "HEAD"]
    response_header = ["Content-Type", "x-goog-resumable"]
    max_age_seconds = 3600
  }

  lifecycle_rule {
    condition {
      age = 365
    }
    action {
      type          = "SetStorageClass"
      storage_class = "NEARLINE"
    }
  }
}

variable "media_cors_origins" {
  type        = list(string)
  default     = []
  description = "Allowed browser origins for resumable signed uploads"
}

# Service account used by the API to mint signed URLs and write objects.
resource "google_service_account" "bls_media_sa" {
  project      = var.project_id
  account_id   = "bls-media"
  display_name = "BLS media signer"
}

resource "google_storage_bucket_iam_member" "bls_media_object_admin" {
  bucket = google_storage_bucket.bls_media.name
  role   = "roles/storage.objectAdmin"
  member = "serviceAccount:${google_service_account.bls_media_sa.email}"
}

output "media_bucket" {
  value = google_storage_bucket.bls_media.name
}
