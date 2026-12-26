# syntax=docker/dockerfile:1

# --- Base dependencies (includes devDependencies for Prisma generate & tsc) ---
FROM node:22-alpine AS deps
WORKDIR /app

COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json

RUN npm ci --workspace=@stagecraft/api --include-workspace-root=false

# --- Build Prisma client & TypeScript output ---
FROM deps AS builder
WORKDIR /app

COPY apps/api apps/api

RUN DATABASE_URL="postgresql://placeholder:placeholder@localhost:5432/placeholder" \
  npm run prisma:generate --workspace=@stagecraft/api \
  && npm run build --workspace=@stagecraft/api

# --- One-shot migration target (safe before scaling API instances) ---
FROM builder AS migrator
WORKDIR /app/apps/api

CMD ["npx", "prisma", "migrate", "deploy"]

# --- Production dependencies only for slim API runtime ---
FROM node:22-alpine AS prod-deps
WORKDIR /app

COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json

RUN npm ci --omit=dev --workspace=@stagecraft/api --include-workspace-root=false \
  && npm cache clean --force

# --- Slim runtime image ---
FROM node:22-alpine AS runner
WORKDIR /app

ENV API_PORT=4000

COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=prod-deps /app/package.json ./package.json
COPY --from=builder /app/apps/api/package.json ./apps/api/package.json
COPY --from=builder /app/apps/api/dist ./apps/api/dist

USER node

EXPOSE 4000

HEALTHCHECK --interval=10s --timeout=5s --retries=5 --start-period=15s \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.API_PORT || 4000) + '/api/health/db').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "apps/api/dist/server.js"]
