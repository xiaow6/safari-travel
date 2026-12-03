# syntax=docker/dockerfile:1
#
# Safiri AI production image (Next.js standalone output).
# Build:  docker build -t safiri-ai .
# Run:    docker run --init -p 3000:3000 -v safiri-data:/data safiri-ai
# See docs/DEPLOY.zh-CN.md before exposing it anywhere.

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

FROM node:${NODE_VERSION}-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=3000 \
    SAFIRI_AI_MODE=demo \
    SAFIRI_DATA_FILE=/data/safiri.json

# Data directory for the single JSON store; mount a volume here.
RUN mkdir -p /data && chown node:node /data && chmod 700 /data

COPY --from=builder --chown=node:node /app/.next/standalone ./
COPY --from=builder --chown=node:node /app/.next/static ./.next/static

USER node
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]

CMD ["node", "server.js"]
