#!/usr/bin/env bash
# ──────────────────────────────────────────────────────────────────────────────
# One-command BLS deploy to GCP. Idempotent and guarded — runs with the
# OPERATOR's own gcloud credentials. See infra/gcp/DEPLOY.md for the full
# step-by-step runbook and prerequisites.
#
# Pipeline:
#   (a) terraform init / plan / apply           in infra/gcp
#   (b) build + push api/web/nginx images       to Artifact Registry
#   (c) database migrations (Prisma + RLS SQL)   via the Cloud SQL Auth Proxy
#   (d) optional seed                            (RUN_SEED=1)
#   (e) Cloud Run rollout                        (replace service + route traffic)
#
# Required env:
#   GCP_PROJECT_ID        target GCP project id
#
# Optional env (with defaults):
#   GCP_REGION=asia-south1            region for AR + Cloud Run
#   ARTIFACT_REPO=bls                 Artifact Registry repository
#   IMAGE_TAG=<git short sha>         tag applied to built images
#   AUTO_APPROVE=0                    set 1 to skip the terraform apply prompt
#   RUN_SEED=0                        set 1 to seed baseline data after migrating
#   SKIP_TERRAFORM=0                  set 1 to skip step (a)
#   SKIP_BUILD=0                      set 1 to skip step (b)
#   SKIP_MIGRATE=0                    set 1 to skip step (c)
#   SKIP_DEPLOY=0                     set 1 to skip step (e)
# ──────────────────────────────────────────────────────────────────────────────
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
GCP_DIR="${REPO_ROOT}/infra/gcp"

# ── Guards / defaults ─────────────────────────────────────────────────────────
: "${GCP_PROJECT_ID:?Set GCP_PROJECT_ID (the target GCP project)}"
GCP_REGION="${GCP_REGION:-asia-south1}"
ARTIFACT_REPO="${ARTIFACT_REPO:-bls}"
IMAGE_TAG="${IMAGE_TAG:-$(git -C "${REPO_ROOT}" rev-parse --short=12 HEAD 2>/dev/null || echo latest)}"
AUTO_APPROVE="${AUTO_APPROVE:-0}"
RUN_SEED="${RUN_SEED:-0}"
SKIP_TERRAFORM="${SKIP_TERRAFORM:-0}"
SKIP_BUILD="${SKIP_BUILD:-0}"
SKIP_MIGRATE="${SKIP_MIGRATE:-0}"
SKIP_DEPLOY="${SKIP_DEPLOY:-0}"

REGISTRY="${GCP_REGION}-docker.pkg.dev/${GCP_PROJECT_ID}/${ARTIFACT_REPO}"

log() { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }

# ── Preflight: required tooling + auth ────────────────────────────────────────
log "Preflight checks"
for tool in gcloud terraform docker pnpm; do
  command -v "${tool}" >/dev/null 2>&1 || { echo "ERROR: '${tool}' is required on PATH." >&2; exit 1; }
done
if ! gcloud auth print-access-token >/dev/null 2>&1; then
  echo "ERROR: not authenticated. Run 'gcloud auth login' (and 'gcloud auth application-default login')." >&2
  exit 1
fi
gcloud config set project "${GCP_PROJECT_ID}" >/dev/null

# ── (a) Terraform ─────────────────────────────────────────────────────────────
if [ "${SKIP_TERRAFORM}" != "1" ]; then
  log "Terraform init / plan / apply (${GCP_DIR})"
  terraform -chdir="${GCP_DIR}" init -input=false
  terraform -chdir="${GCP_DIR}" plan -input=false -out=tfplan
  if [ "${AUTO_APPROVE}" = "1" ]; then
    terraform -chdir="${GCP_DIR}" apply -input=false -auto-approve tfplan
  else
    terraform -chdir="${GCP_DIR}" apply -input=false tfplan
  fi
  rm -f "${GCP_DIR}/tfplan"
else
  log "Skipping Terraform (SKIP_TERRAFORM=1)"
fi

# Read connection details from Terraform outputs (used by later steps).
INSTANCE_CONNECTION_NAME="$(terraform -chdir="${GCP_DIR}" output -raw instance_connection_name 2>/dev/null || true)"
if [ -z "${INSTANCE_CONNECTION_NAME}" ]; then
  echo "WARNING: could not read 'instance_connection_name' from Terraform outputs." >&2
  echo "         Migrations (step c) require it; export INSTANCE_CONNECTION_NAME manually if needed." >&2
fi

# ── (b) Build + push images (mirrors .github/workflows/build-images.yml) ──────
if [ "${SKIP_BUILD}" != "1" ]; then
  log "Configuring Docker for Artifact Registry"
  gcloud auth configure-docker "${GCP_REGION}-docker.pkg.dev" --quiet

  build_and_push() {
    local name="$1" dockerfile="$2"
    log "Build & push ${name}:${IMAGE_TAG}"
    docker build -f "${REPO_ROOT}/${dockerfile}" \
      -t "${REGISTRY}/${name}:${IMAGE_TAG}" \
      -t "${REGISTRY}/${name}:latest" \
      "${REPO_ROOT}"
    docker push "${REGISTRY}/${name}:${IMAGE_TAG}"
    docker push "${REGISTRY}/${name}:latest"
  }

  build_and_push "bls-api"   "infra/docker/api.Dockerfile"
  build_and_push "bls-web"   "infra/docker/web.Dockerfile"
  build_and_push "bls-nginx" "infra/docker/nginx.Dockerfile"
else
  log "Skipping image build/push (SKIP_BUILD=1)"
fi

# ── (c) Migrations through the Cloud SQL Auth Proxy ───────────────────────────
if [ "${SKIP_MIGRATE}" != "1" ]; then
  : "${INSTANCE_CONNECTION_NAME:?INSTANCE_CONNECTION_NAME is required for migrations}"
  log "Running database migrations against ${INSTANCE_CONNECTION_NAME}"
  GCP_PROJECT_ID="${GCP_PROJECT_ID}" \
  INSTANCE_CONNECTION_NAME="${INSTANCE_CONNECTION_NAME}" \
    bash "${SCRIPT_DIR}/migrate-cloudsql.sh" migrate

  # ── (d) Optional seed ───────────────────────────────────────────────────────
  if [ "${RUN_SEED}" = "1" ]; then
    log "Seeding baseline data"
    GCP_PROJECT_ID="${GCP_PROJECT_ID}" \
    INSTANCE_CONNECTION_NAME="${INSTANCE_CONNECTION_NAME}" \
      bash "${SCRIPT_DIR}/migrate-cloudsql.sh" seed
  fi
else
  log "Skipping migrations (SKIP_MIGRATE=1)"
fi

# ── (e) Cloud Run rollout ─────────────────────────────────────────────────────
if [ "${SKIP_DEPLOY}" != "1" ]; then
  log "Rolling out the API to Cloud Run"
  RENDERED="$(mktemp)"
  trap 'rm -f "${RENDERED}"' EXIT
  sed -e "s/PROJECT_ID/${GCP_PROJECT_ID}/g" \
      -e "s/REGION/${GCP_REGION}/g" \
      "${GCP_DIR}/cloud-run.api.yaml" > "${RENDERED}"

  gcloud run services replace "${RENDERED}" --region "${GCP_REGION}" --quiet
  gcloud run services update-traffic bls-api --region "${GCP_REGION}" --to-latest --quiet
else
  log "Skipping Cloud Run rollout (SKIP_DEPLOY=1)"
fi

log "Deploy complete (project=${GCP_PROJECT_ID}, region=${GCP_REGION}, tag=${IMAGE_TAG})"
echo "Verify health:    curl -fsS https://<api-host>/api/v1/health"
echo "Verify readiness: curl -fsS https://<api-host>/api/v1/readiness"
