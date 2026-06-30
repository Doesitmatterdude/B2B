# Multi-stage build for the React 18 + Vite frontend, served as static assets.
# Build context is the repo root so the pnpm workspace (incl. @bls/shared) resolves.

# ── deps ────────────────────────────────────────────────────────────────────
FROM node:20-bookworm-slim AS deps
ENV PNPM_HOME=/pnpm
ENV PATH="$PNPM_HOME:$PATH"
RUN corepack enable
WORKDIR /repo
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml* ./
COPY packages/shared/package.json packages/shared/
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile=false

# ── build ───────────────────────────────────────────────────────────────────
FROM deps AS build
WORKDIR /repo
COPY packages/shared packages/shared
COPY apps/web apps/web
RUN pnpm --filter @bls/shared build \
 && pnpm --filter @bls/web build

# ── runtime (static files via nginx) ─────────────────────────────────────────
FROM nginx:1.27-alpine AS runtime
COPY --from=build /repo/apps/web/dist /usr/share/nginx/html
EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
