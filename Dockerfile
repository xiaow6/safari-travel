# syntax=docker/dockerfile:1
#
# Safiri AI production image (Next.js standalone output).
# Build:  docker build -t safiri-ai .
# First deployment (create an administrator, set a password, start):
#         see docs/DEPLOY.zh-CN.md. The image defaults to SAFIRI_AUTH_MODE=required.

# Keep in step with .nvmrc.
ARG NODE_VERSION=22.21.1

FROM node:${NODE_VERSION}-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

FROM node:${NODE_VERSION}-alpine AS builder
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1 \
    SAFIRI_AI_MODE=demo \
    SAFIRI_DATA_FILE=:memory:
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# Fonts are bundled under app/fonts and the geist package: no CDN access.
RUN npm run build
# Operator commands (create-org, create-admin, set-password, backup/restore,
# reencrypt-profiles) as self-contained ESM files, so the runtime image needs
# neither tsx nor the TypeScript sources.
RUN node_modules/.bin/esbuild scripts/create-org.ts scripts/create-admin.ts scripts/set-password.ts scripts/backup.ts scripts/reencrypt-profiles.ts \
      --bundle --platform=node --target=node22 --format=esm \
      --outdir=/app/ops --out-extension:.js=.mjs --log-level=warning \
      "--banner:js=import{createRequire as __cr}from'node:module';const require=__cr(import.meta.url);"

FROM node:${NODE_VERSION}-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=3000 \
    SAFIRI_AI_MODE=demo \
    SAFIRI_AUTH_MODE=required \
    SAFIRI_DATA_FILE=/data/safiri.json \
    SAFIRI_RECEIPT_FILE_DIR=/receipts

# pg_dump / pg_restore for ops/backup.mjs with DATABASE_URL (same major
# version as the compose database, postgres:17).
RUN apk add --no-cache postgresql17-client

# /data: the JSON store (unused with DATABASE_URL). /receipts: receipt
# documents (photos, PDFs), which are never in the JSON file or the database.
# Mount a volume on each; an empty named volume takes this owner and mode.
RUN mkdir -p /data /receipts && chown node:node /data /receipts && chmod 700 /data /receipts

COPY --from=builder --chown=node:node /app/.next/standalone ./
COPY --from=builder --chown=node:node /app/.next/static ./.next/static
# Read-only for the app user: run with `node ops/create-admin.mjs ...`,
# `node ops/backup.mjs backup|restore ...` (docs/DATABASE.zh-CN.md).
COPY --from=builder /app/ops ./ops

USER node
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]

CMD ["node", "server.js"]
