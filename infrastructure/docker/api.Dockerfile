# syntax=docker/dockerfile:1.7
#
# Quantz self-hosted API + WebSocket relay (apps/api).
# Build context: repository root.
#   docker build -f infrastructure/docker/api.Dockerfile -t quantz-api .
#
# apps/api only depends on Node built-ins (node:sqlite, node:http, node:crypto) and `ws`,
# and runs TypeScript through tsx. It does not import any workspace package, so the image
# installs just those two packages instead of the whole editor workspace tree.

FROM node:24-bookworm-slim AS base

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8787 \
    QUANTZ_API_DATA_DIR=/data

WORKDIR /app

# Root files the API needs: the shared tsconfig (apps/api extends it) and the API package.
COPY tsconfig.base.json ./tsconfig.base.json
COPY apps/api/package.json ./apps/api/package.json
COPY apps/api/tsconfig.json ./apps/api/tsconfig.json

# Install the production dependency (ws) and the TypeScript runner (tsx, pinned to the
# version in the root lockfile). --no-save keeps the copy of package.json identical to
# the repository.
RUN npm install --no-audit --no-fund --omit=dev ws@8.23.4 \
 && npm install --no-audit --no-fund --no-save tsx@4.23.18 \
 && npm cache clean --force

COPY apps/api/src ./apps/api/src

# Run unprivileged. The official node image ships a `node` user (uid 1000).
RUN mkdir -p /data && chown -R node:node /data /app
USER node

WORKDIR /app/apps/api

EXPOSE 8787
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 8787) + '/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["/app/node_modules/.bin/tsx", "src/index.ts"]
