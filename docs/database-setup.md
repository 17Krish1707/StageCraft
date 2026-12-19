# Stagecraft Local Database Setup

Stagecraft uses **PostgreSQL 16** running locally via Docker Compose.

## 1. Prerequisites
- Docker Desktop (running)
- Node.js 22+ and npm 10+

## 2. Configure Environment Variables
Copy the example environment file at the repository root:

```bash
cp .env.example .env
```

Never commit `.env` or real production credentials to Git.

## 3. Start PostgreSQL 16
From the repository root:

```bash
docker compose up -d postgres
```

Verify the container is healthy:

```bash
docker compose ps
```

## 4. Generate Prisma Client & Apply Migrations
From the repository root:

```bash
npm run prisma:generate --workspace=@stagecraft/api
npm run prisma:migrate --workspace=@stagecraft/api
```

## 5. Run the Database Smoke Test & API
```bash
npm run db:smoke --workspace=@stagecraft/api
npm run dev:api
```

Check health endpoints:
- `GET http://localhost:4000/api/health`
- `GET http://localhost:4000/api/health/db`
