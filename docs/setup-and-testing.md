# Stagecraft Local Setup & Testing Guide

## 1. Prerequisites
- **Node.js:** `20.19+` or `22.12+` (verified on `v22.20.0`)
- **npm:** `10+`
- **Docker Desktop:** Running (for PostgreSQL 16)

## 2. Environment Configuration
1. Copy the root example file:
   ```bash
   cp .env.example .env
   ```
2. Set a strong random `JWT_ACCESS_SECRET` (at least 32 characters, not starting with `REPLACE_WITH_`) in `.env`.
3. Never commit `.env` or real credentials to Git.

## 3. Start PostgreSQL 16 & Run Migrations
From the repository root:
```bash
docker compose up -d postgres --wait
npm run prisma:generate --workspace=@stagecraft/api
npm run prisma:migrate --workspace=@stagecraft/api
npm run prisma:validate --workspace=@stagecraft/api
```

Verify database connectivity with the smoke test:
```bash
npm run db:smoke --workspace=@stagecraft/api
```

## 4. Start the API & Frontend Dev Servers
Run in separate terminals from the repository root:
```bash
# Terminal 1 — Express API on http://localhost:4000
npm run dev:api

# Terminal 2 — Vite + React on http://localhost:5173 (proxies /api -> localhost:4000)
npm run dev:web
```

Health endpoints:
- `GET http://localhost:4000/api/health`
- `GET http://localhost:4000/api/health/db` (runs `SELECT 1` against PostgreSQL)

## 5. Provisioning an Initial Organizer Account
Set `ORGANIZER_SEED_NAME`, `ORGANIZER_SEED_EMAIL`, and `ORGANIZER_SEED_PASSWORD` in `.env` (or your shell), then run:
```bash
npm run provision:organizer --workspace=@stagecraft/api
```
Then log in normally via `POST /api/auth/login`.

## 6. Running Tests, Typecheck, Lint & Build
```bash
# All PostgreSQL-backed integration & concurrency tests
npm test --workspace=@stagecraft/api

# Typecheck, lint, and production build across both workspaces
npm run typecheck
npm run lint
npm run build
```

## 7. Common Local Troubleshooting
- **Windows PostgreSQL hangs or closes connection on `localhost:5432`:**
  - On Windows with Docker Desktop + WSL2, `wslrelay` can bind `::1:5432` (IPv6) while Docker listens on `:::5432`, causing `localhost` connections to hang.
  - **Fix:** Use `127.0.0.1:5432` instead of `localhost:5432` in `DATABASE_URL` (already set as the default in `.env.example`).
- **Docker daemon not running:**
  - Start Docker Desktop before running `docker compose up -d postgres`, `prisma migrate`, `db:smoke`, or `npm test`.
- **`Invalid environment configuration: JWT_ACCESS_SECRET`:**
  - Ensure root `.env` exists and `JWT_ACCESS_SECRET` is at least 32 characters and does not start with `REPLACE_WITH_`.
