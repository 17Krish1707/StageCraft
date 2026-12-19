# Milestone 2B1 Learning Notes — Registration, Login & Access Authentication

This guide explains how Stagecraft's authentication slice works by tracing the **actual code** in `apps/api`.

---

## 1. Core Concepts
- **HTTP Request & Response:** Clients send a method (`POST`/`GET`), URL path (`/api/auth/login`), headers (`Authorization`, `Content-Type`), and optional JSON body; Express responds with an HTTP status code (`201`, `200`, `400`, `401`, `409`) and JSON.
- **API Endpoint:** A URL + HTTP method pair (`POST /api/auth/register`, `POST /api/auth/login`, `GET /api/auth/me`).
- **`POST` vs. `GET`:** `POST` sends credentials in the request body (never in the URL); `GET` reads protected profile data without mutating server state.
- **Zod Validation (`auth.schema.ts`):** Validates `req.body` and normalizes `email` (`.trim().toLowerCase()`) before any DB query runs.
- **Password Hashing (`argon2id`):** One-way, salted, memory-hard hashing (`argon2.hash(password, { type: argon2.argon2id })`). Plaintext passwords are never stored or logged.
- **JWT & Bearer Auth:** A signed `HS256` token (`sub: user.id`, `role: user.role`, `exp: 15m`) sent in `Authorization: Bearer <token>`.

---

## 2. Tracing Real Requests Through Stagecraft's Code

### A. Registration Request (`POST /api/auth/register`)
1. **Route (`apps/api/src/modules/auth/auth.routes.ts`):**
   - `registerSchema.safeParse(req.body)` validates `name` (2–100 chars), normalized `email`, and `password` (8–128 chars). Invalid input throws `AppError(400, 'VALIDATION_ERROR', ...)`.
2. **Service (`apps/api/src/modules/auth/auth.service.ts` → `registerCustomer()`):**
   - Hashes the password with `argon2.hash(input.password, { type: argon2.argon2id })`.
   - Calls `prisma.user.create({ data: { email, passwordHash, name, role: 'CUSTOMER' }, select: { id, email, name, role, createdAt } })`.
   - Notice `role: 'CUSTOMER'` is hardcoded, so any client-supplied `role` is ignored, and `select` ensures `passwordHash` is never returned.
   - If PostgreSQL throws unique-constraint error `P2002`, it is caught and converted to `AppError(409, 'EMAIL_ALREADY_REGISTERED', ...)`.
3. **Auto-Authentication:**
   - Calls `signAccessToken(user.id, user.role)` and returns `201 Created` with `{ accessToken, tokenType: 'Bearer', expiresIn: '15m', user }` so the newly registered customer is immediately signed in.

### B. Login Request (`POST /api/auth/login`)
1. **Route (`auth.routes.ts`):** Validates `email` and `password` with `loginSchema`.
2. **Service (`loginUser()`):**
   - Queries `prisma.user.findUnique({ where: { email: input.email }, select: { id, email, name, role, passwordHash, createdAt } })`.
   - If no user is found, throws `AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.')`.
   - Calls `argon2.verify(user.passwordHash, input.password)`. If `false`, throws the **exact same generic `401`** so attackers cannot tell whether the email exists.
   - Calls `signAccessToken(user.id, user.role)` using `env.JWT_ACCESS_SECRET` and `HS256`, returning `200 OK` with `{ accessToken, tokenType: 'Bearer', expiresIn, user }`.

### C. Protected Request (`GET /api/auth/me`)
1. **Middleware (`apps/api/src/modules/auth/auth.middleware.ts` → `requireAuth`):**
   - Reads `req.headers.authorization` and splits whitespace into exactly 2 parts (`['Bearer', token]`). Missing or malformed headers immediately pass `AppError(401, 'UNAUTHORIZED', ...)` to `next()`.
   - Calls `jwt.verify(token, env.JWT_ACCESS_SECRET, { algorithms: ['HS256'] })`. Expired or tampered tokens throw and become `AppError(401, 'INVALID_TOKEN', ...)`.
   - Checks `decoded.sub` and `decoded.role` against `VALID_ROLES` and attaches `req.auth = { userId: decoded.sub, role: decoded.role }`.
2. **Route & Service (`auth.routes.ts` → `getCurrentUserProfile(req.auth.userId)`):**
   - Fetches `{ id, email, name, role, createdAt }` from PostgreSQL via Prisma (`select` explicitly excludes `passwordHash` and `refreshSessions`) and returns `200 OK`.

---

## 3. Inspecting API Responses & Debugging Failures
- **Inspecting status codes & bodies in PowerShell:**
  ```powershell
  $res = Invoke-WebRequest -Uri "http://localhost:4000/api/auth/register" -Method POST -ContentType "application/json" -Body '{"name":"Aarav","email":"aarav@example.com","password":"Password123!"}'
  $res.StatusCode; $res.Content
  ```
- **Common Failures & Fixes:**
  - `400 VALIDATION_ERROR`: Check `name` (>= 2 chars), valid `email`, and `password` (>= 8 chars).
  - `401 UNAUTHORIZED`: Ensure header is `Authorization: Bearer <token>` with exactly one scheme and one token.
  - `401 INVALID_TOKEN`: Token expired (`15m`), signed with a different `JWT_ACCESS_SECRET`, or malformed.
  - `409 EMAIL_ALREADY_REGISTERED`: Email (after `.trim().toLowerCase()`) already exists in `users`.

---

## 4. Running & Interpreting Automated Tests
Run the PostgreSQL-backed Vitest + Supertest suite:
```bash
npm test --workspace=@stagecraft/api
```
- Vitest executes [apps/api/src/tests/auth.test.ts](file:///c:/Users/Krish/Desktop/projects/project2/apps/api/src/tests/auth.test.ts) against the real PostgreSQL container (`stagecraft-postgres`) and cleans up only its own `m2b1-*@stagecraft.local` test rows in `afterAll`.
- A passing run prints `13 passed (13)` with green checkmarks for every registration, Argon2id hash, RBAC lock, login, Bearer middleware, `/me`, and CORS assertion.
