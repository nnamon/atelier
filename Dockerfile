# The version that the tests run with
ARG BUN_VERSION=1.5.0

# Stage 1: Build web UI bundle
FROM oven/bun:${BUN_VERSION}-slim AS builder
WORKDIR /app

COPY package.json bun.lock ./
COPY packages/shared/package.json packages/shared/package.json
COPY apps/server/package.json apps/server/package.json
COPY apps/web/package.json apps/web/package.json
RUN bun install --frozen-lockfile

COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY apps/server apps/server
COPY apps/web apps/web
RUN bun --filter @atelier/web build

# Stage 2: Minimal non-root runtime image
FROM oven/bun:${BUN_VERSION}-slim AS runtime
WORKDIR /app

COPY package.json bun.lock ./
COPY packages/shared/package.json packages/shared/package.json
COPY apps/server/package.json apps/server/package.json
COPY apps/web/package.json apps/web/package.json
RUN bun install --frozen-lockfile --production

COPY --chown=bun:bun tsconfig.base.json ./
COPY --chown=bun:bun packages/shared packages/shared
COPY --chown=bun:bun apps/server apps/server
# Served at /api/docs and /api/skill
COPY --chown=bun:bun docs/api.md docs/api.md
COPY --chown=bun:bun skills skills
COPY --chown=bun:bun --from=builder /app/apps/web/dist /app/apps/web/dist

RUN mkdir -p /data && chown bun:bun /data

USER bun

ENV NODE_ENV=production
ENV ATELIER_HOST=0.0.0.0
ENV ATELIER_PORT=4173
ENV ATELIER_DATA_DIR=/data
ENV ATELIER_WEB_DIST_DIR=/app/apps/web/dist

VOLUME ["/data"]
EXPOSE 4173

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD bun -e 'fetch("http://127.0.0.1:" + (process.env.ATELIER_PORT || 4173) + "/api/health").then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))'

CMD ["bun", "run", "apps/server/src/index.ts"]
