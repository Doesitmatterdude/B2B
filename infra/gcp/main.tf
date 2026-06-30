# ──────────────────────────────────────────────────────────────────────────────
# Terraform + provider configuration and cross-resource wiring for BLS on GCP.
#
# Resources are split by concern across sibling files:
#   - cloud-sql.tf     Cloud SQL Postgres 15 (daily backups + PITR — Req 22.2/22.3)
#   - memorystore.tf   Memorystore Redis 7 (OTP/tokens/buckets/BullMQ)
#   - gcs-bucket.tf    Private media bucket + signer service account (Req 21)
#   - secrets.tf       Secret Manager containers + generated DB password
#   - variables.tf     non-secret input variables
#   - outputs.tf       connection name / IP / bucket / redis host outputs
# ──────────────────────────────────────────────────────────────────────────────

terraform {
  required_version = ">= 1.5.0"

  required_providers {
    google = {
      source  = "hashicorp/google"
      version = ">= 5.0, < 7.0"
    }
    random = {
      source  = "hashicorp/random"
      version = ">= 3.5"
    }
  }

  # Remote state is recommended for a shared production deployment. Configure a
  # GCS backend by uncommenting and supplying a bucket (see DEPLOY.md):
  #
  # backend "gcs" {
  #   bucket = "bls-terraform-state"
  #   prefix = "gcp"
  # }
}

provider "google" {
  project = var.project_id
  region  = var.region
}

provider "random" {}

# Enable the Google Cloud APIs the stack depends on. `disable_on_destroy = false`
# keeps services enabled if the Terraform config is torn down.
resource "google_project_service" "required" {
  for_each = toset([
    "sqladmin.googleapis.com",
    "redis.googleapis.com",
    "run.googleapis.com",
    "secretmanager.googleapis.com",
    "artifactregistry.googleapis.com",
    "storage.googleapis.com",
    "servicenetworking.googleapis.com",
    "iam.googleapis.com",
  ])
  project            = var.project_id
  service            = each.value
  disable_on_destroy = false
}

# Generated password for the Cloud SQL application role. Stored in Secret Manager
# (secrets.tf); never emitted to source control or tfvars.
resource "random_password" "bls_app" {
  length  = 32
  special = true
  # Avoid characters that complicate DSNs / shell quoting in connection strings.
  override_special = "_-."
}
