# Milestone 2B3 Learning Notes — RBAC & Secure Organizer Provisioning

This guide explains how Stagecraft enforces **Role-Based Access Control (RBAC)** and provisions `ORGANIZER` accounts safely without exposing public privilege escalation.

---

## 1. Authentication vs. Authorization (`401` vs. `403`)
- **Authentication ("Who are you?"):** Handled by `requireAuth` in [auth.middleware.ts](file:///c:/Users/Krish/Desktop/projects/project2/apps/api/src/modules/auth/auth.middleware.ts). If the `Bearer` JWT is missing, malformed, or expired, Express returns **`401 Unauthorized`**.
- **Authorization ("Are you allowed to do this?"):** Handled by `requireRole(...allowedRoles)` in [auth.middleware.ts](file:///c:/Users/Krish/Desktop/projects/project2/apps/api/src/modules/auth/auth.middleware.ts). If the user *is* logged in (e.g., as a `CUSTOMER`), but tries to access an `ORGANIZER` or `ADMIN` endpoint, Express returns **`403 Forbidden`**.

## 2. What RBAC Means
**Role-Based Access Control (RBAC)** assigns permissions to named roles (`CUSTOMER`, `ORGANIZER`, `ADMIN` in `UserRole` inside `schema.prisma`) instead of hardcoding individual user IDs.
- Public routes (`/api/health`, future `/api/events`) require no role.
- Organizer routes (`/api/organizer/me`) require `requireRole('ORGANIZER', 'ADMIN')`.
- Admin routes (`/api/admin/me`) require `requireRole('ADMIN')`.

## 3. How `requireAuth` and `requireRole` Work Together in Express
In [organizer.routes.ts](file:///c:/Users/Krish/Desktop/projects/project2/apps/api/src/modules/organizer/organizer.routes.ts):
```ts
organizerRouter.get('/me', requireAuth, requireRole('ORGANIZER', 'ADMIN'), handler);
```
1. Express executes `requireAuth` first: verifies the `HS256` JWT and sets `req.auth = { userId, role }`.
2. Next, Express executes `requireRole('ORGANIZER', 'ADMIN')`: queries PostgreSQL for `dbUser.role`, updates `req.auth.role = dbUser.role`, and verifies `allowedRoles.includes(dbUser.role)`.
3. Finally, the route handler calls `getCurrentUserProfile(req.auth.userId)` and returns `{ user }`.
Notice we **never** mount `requireAuth` or `requireRole` globally on `app`, so public routes remain open.

## 4. Why Roles Must Not Be Trusted from Request Bodies or Stale JWTs
- **Never trust `req.body`, query params, or custom headers (`x-user-role`):** Anyone can send `{ "role": "ADMIN" }` in `curl` or Postman.
- **Why `requireRole` checks PostgreSQL instead of trusting the 15-minute JWT `role` claim:** If an organizer is demoted to `CUSTOMER` in PostgreSQL, their existing 15-minute JWT still contains `role: "ORGANIZER"` until it expires. By querying `prisma.user.findUnique({ where: { id: req.auth.userId }, select: { role: true } })`, role demotions and promotions take effect **immediately**.
- **Trade-off:** One fast primary-key `SELECT role` per privileged organizer/admin request in exchange for immediate revocation/demotion consistency without Redis permission caches.

## 5. How Organizer Provisioning Works (vs. Public Registration)
- **Public Registration (`POST /api/auth/register`):** Hardcodes `role: 'CUSTOMER'`.
- **Organizer Provisioning ([provision-organizer.ts](file:///c:/Users/Krish/Desktop/projects/project2/apps/api/src/modules/auth/provision-organizer.ts) + [src/scripts/provision-organizer.ts](file:///c:/Users/Krish/Desktop/projects/project2/apps/api/src/scripts/provision-organizer.ts)):**
  - Reads `ORGANIZER_SEED_NAME`, `ORGANIZER_SEED_EMAIL`, and `ORGANIZER_SEED_PASSWORD` from environment variables (never hardcoded, never logged).
  - Reuses `hashPassword()` from [auth.service.ts](file:///c:/Users/Krish/Desktop/projects/project2/apps/api/src/modules/auth/auth.service.ts) (Argon2id).
  - **Idempotent & Safe to Rerun:**
    - New email → creates `ORGANIZER` (`CREATED`).
    - Existing `ORGANIZER` → leaves password and profile untouched (`UNCHANGED`).
    - Existing `CUSTOMER` or `ADMIN` → fails with `409 ROLE_CONFLICT` rather than silently promoting.

## 6. How to Run Provisioning & Test Permissions Locally
1. Set `ORGANIZER_SEED_NAME`, `ORGANIZER_SEED_EMAIL`, and `ORGANIZER_SEED_PASSWORD` in your local `.env` (or pass them in the shell).
2. Run:
   ```bash
   npm run provision:organizer --workspace=@stagecraft/api
   ```
3. Log in normally via `POST /api/auth/login` with that email/password to receive an `accessToken` + `HttpOnly` refresh cookie, then call `GET /api/organizer/me` with `Authorization: Bearer <accessToken>`.

## 7. Debugging Authorization Failures
- **`401 UNAUTHORIZED`:** Missing or malformed `Authorization: Bearer <token>` header.
- **`403 FORBIDDEN`:** Token is valid, but `users.role` in PostgreSQL is not in `allowedRoles`. Inspect in `psql`: `SELECT id, email, role FROM users;`.
- **`409 ROLE_CONFLICT` during provisioning:** The email is already registered as a `CUSTOMER`; use a dedicated organizer email.
- **Run all RBAC & provisioning tests:** `npm test --workspace=@stagecraft/api`
