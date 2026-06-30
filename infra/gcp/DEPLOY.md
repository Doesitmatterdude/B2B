# BLS — GCP Deployment Runbook

This runbook deploys the Bucato Laundry Service (BLS) stack to Google Cloud
Platform: **Cloud SQL** (Postgres 15, daily backups + PITR), **Memorystore**
(Redis 7), a **private GCS** media bucket, and the API on **Cloud Run**.

All commands below are run **locally by the operator using their own
credentials**. No secrets are committed to the repository — application secrets
live in **GCP Secret Manager**, and the Cloud SQL app-role password is generated
by Terraform and stored there automatically.

> The automated pipeline is `infra/scripts/deploy.sh`. You can run the whole
> thing with one command (see [§6](#6-one-command-deploy)) or perform each step
> manually as documented below.

---

## 1. Prerequisites

Install and authenticate the tooling:

| Tool | Purpose | Install |
| --- | --- | --- |
| `gcloud` | GCP CLI / auth | https://cloud.google.com/sdk/docs/install |
| `terraform` (>= 1.5) | provision infrastructure | https://developer.hashicorp.com/terraform/install |
| `docker` | build/push images | https://docs.docker.com/get-docker/ |
| `cloud-sql-proxy` (v2) | migrate via an authenticated tunnel | https://cloud.google.com/sql/docs/postgres/connect-auth-proxy |
| `pnpm` (>= 9) + Node 20 | run Prisma migrations/seed | https://pnpm.io/installation |

Authenticate (both user and application-default credentials):

```bash
gcloud auth login
gcloud auth application-default login
gcloud config set project YOUR_PROJECT_ID
```

You need a **GCP project with billing enabled** and an account with roles to
create the resources (e.g. `roles/owner`, or the narrower set:
`roles/cloudsql.admin`, `roles/redis.admin`, `roles/storage.admin`,
`roles/run.admin`, `roles/secretmanager.admin`, `roles/iam.serviceAccountAdmin`,
`roles/artifactregistry.admin`, `roles/serviceusage.serviceUsageAdmin`).

### Enable required APIs

Terraform enables these automatically (`google_project_service`), but you can
pre-enable them:

```bash
gcloud services enable \
  sqladmin.googleapis.com redis.googleapis.com run.googleapis.com \
  secretmanager.googleapis.com artifactregistry.googleapis.com \
  storage.googleapis.com servicenetworking.googleapis.com iam.googleapis.com
```

### Create the Artifact Registry repository (once)

```bash
gcloud artifacts repositories create bls \
  --repository-format=docker \
  --location=asia-south1 \
  --description="BLS container images"
```

---

## 2. Provision infrastructure (Terraform)

```bash
cd infra/gcp
cp terraform.tfvars.example terraform.tfvars
# Edit terraform.tfvars: set project_id and a globally-unique media_bucket_name.

terraform init
terraform plan -out=tfplan
terraform apply tfplan
```

This creates Cloud SQL, Memorystore, the GCS bucket + signer service account,
and the Secret Manager containers. Capture the outputs you'll need next:

```bash
terraform output instance_connection_name   # PROJECT:REGION:bls-postgres
terraform output instance_private_ip
terraform output redis_host
terraform output media_bucket
terraform output media_service_account
```

---

## 3. Populate application secrets (one time)

Terraform created the secret **containers** and already stored the generated DB
password (`bls-app-db-password`), the composed `bls-database-url`, and
`bls-redis-url`. You must add **versions** for the operator-supplied secrets the
API consumes. Use strong random values (>= 32 chars for the signing secrets):

```bash
add_secret() { printf '%s' "$2" | gcloud secrets versions add "$1" --data-file=-; }

add_secret bls-jwt-access-secret    "$(openssl rand -base64 48)"
add_secret bls-jwt-refresh-secret   "$(openssl rand -base64 48)"
add_secret bls-csrf-secret          "$(openssl rand -base64 48)"
add_secret bls-whatsapp-access-token "YOUR_WHATSAPP_TOKEN"
add_secret bls-sms-api-key          "YOUR_SMS_API_KEY"
add_secret bls-vapid-public-key     "YOUR_VAPID_PUBLIC_KEY"
add_secret bls-vapid-private-key    "YOUR_VAPID_PRIVATE_KEY"
```

The Cloud Run runtime service account (`media_service_account` output) is already
granted `roles/secretmanager.secretAccessor` on every secret by Terraform.

> `cloud-run.api.yaml` mounts `bls-database-url`, `bls-redis-url`,
> `bls-jwt-access-secret`, and `bls-jwt-refresh-secret`. If you wire additional
> env (CSRF/WhatsApp/SMS/VAPID) into the service, add matching `secretKeyRef`
> entries referencing the secret names above.

---

## 4. Build & push images

```bash
gcloud auth configure-docker asia-south1-docker.pkg.dev --quiet

REGISTRY=asia-south1-docker.pkg.dev/YOUR_PROJECT_ID/bls
TAG=$(git rev-parse --short=12 HEAD)

docker build -f infra/docker/api.Dockerfile   -t "$REGISTRY/bls-api:$TAG"   -t "$REGISTRY/bls-api:latest"   .
docker build -f infra/docker/web.Dockerfile   -t "$REGISTRY/bls-web:$TAG"   -t "$REGISTRY/bls-web:latest"   .
docker build -f infra/docker/nginx.Dockerfile -t "$REGISTRY/bls-nginx:$TAG" -t "$REGISTRY/bls-nginx:latest" .

docker push "$REGISTRY/bls-api:$TAG"   && docker push "$REGISTRY/bls-api:latest"
docker push "$REGISTRY/bls-web:$TAG"   && docker push "$REGISTRY/bls-web:latest"
docker push "$REGISTRY/bls-nginx:$TAG" && docker push "$REGISTRY/bls-nginx:latest"
```

---

## 5. First migration + seed

Run migrations through the Cloud SQL Auth Proxy (the helper opens a short-lived
authenticated tunnel, reads the generated password from Secret Manager, runs
Prisma `migrate deploy` + the RLS SQL, then closes the tunnel):

```bash
export GCP_PROJECT_ID=YOUR_PROJECT_ID
export INSTANCE_CONNECTION_NAME=$(terraform -chdir=infra/gcp output -raw instance_connection_name)

bash infra/scripts/migrate-cloudsql.sh migrate

# Optional: seed baseline data (operator tenant, admin user, item catalog, defaults)
bash infra/scripts/migrate-cloudsql.sh seed
```

---

## 6. One-command deploy

`infra/scripts/deploy.sh` runs steps 2 + 4 + 5 + the Cloud Run rollout in order.
It is idempotent and fails fast if a required tool, credential, or variable is
missing.

```bash
export GCP_PROJECT_ID=YOUR_PROJECT_ID
# Optional overrides:
#   GCP_REGION=asia-south1  ARTIFACT_REPO=bls  IMAGE_TAG=$(git rev-parse --short=12 HEAD)
#   AUTO_APPROVE=1   # skip the terraform apply prompt
#   RUN_SEED=1       # seed after migrating
#   SKIP_TERRAFORM=1 SKIP_BUILD=1 SKIP_MIGRATE=1 SKIP_DEPLOY=1   # run a subset

bash infra/scripts/deploy.sh
```

The rollout substitutes `PROJECT_ID`/`REGION` into `cloud-run.api.yaml`, then:

```bash
gcloud run services replace <rendered>.yaml --region asia-south1
gcloud run services update-traffic bls-api --region asia-south1 --to-latest
```

---

## 7. Smoke verification

Find the service URL and check liveness + readiness (readiness verifies Postgres
and Redis connectivity):

```bash
API_URL=$(gcloud run services describe bls-api --region asia-south1 --format='value(status.url)')

curl -fsS "$API_URL/api/v1/health"     # {"status":"ok",...}
curl -fsS "$API_URL/api/v1/readiness"  # {"status":"ok","checks":{"database":"up","redis":"up"}}
```

A non-200 from `/readiness` means the service is up but a dependency (DB/Redis)
is unreachable — check the Cloud SQL connector annotation, the secret values, and
VPC connectivity to Memorystore.

---

## 8. Rollback

Cloud Run keeps every revision; roll back by shifting traffic to the previous
known-good revision:

```bash
# List revisions (newest first)
gcloud run revisions list --service bls-api --region asia-south1

# Route 100% of traffic to a specific previous revision
gcloud run services update-traffic bls-api \
  --region asia-south1 \
  --to-revisions REVISION_NAME=100
```

Notes:
- **Database migrations are not auto-reverted.** Prisma migrations are designed
  to be forward-only; write a new migration to undo a schema change rather than
  rolling the database back. Cloud SQL PITR / daily backups (Req 22.2/22.3) are
  available for disaster recovery — see `infra/gcp/restore-runbook.md`.
- Re-running `deploy.sh` with `SKIP_TERRAFORM=1 SKIP_MIGRATE=1` and a previous
  `IMAGE_TAG` redeploys an earlier image build.

---

## 9. What gets created

| Resource | File | Notes |
| --- | --- | --- |
| Cloud SQL (Postgres 15) | `cloud-sql.tf` | REGIONAL HA, daily backups + PITR (Req 22.2/22.3), private IP, `require_ssl` |
| Memorystore (Redis 7) | `memorystore.tf` | STANDARD_HA, AUTH + in-transit encryption, RDB persistence |
| GCS media bucket | `gcs-bucket.tf` | private, public-access prevention enforced (Req 21) |
| Secret Manager | `secrets.tf` | generated DB password + DB/Redis URLs; containers for JWT/CSRF/WhatsApp/SMS/VAPID |
| Provider + APIs | `main.tf` | provider config, required APIs, generated DB password |
| Inputs / Outputs | `variables.tf` / `outputs.tf` | non-secret parameters and connection details |
| Cloud Run service | `cloud-run.api.yaml` | rendered + applied by `deploy.sh` |

---

## 10. Validating the Terraform locally

If you have Terraform installed, format-check and validate before applying:

```bash
terraform -chdir=infra/gcp fmt -check
terraform -chdir=infra/gcp init -backend=false
terraform -chdir=infra/gcp validate
```
