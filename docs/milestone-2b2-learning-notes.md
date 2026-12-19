# Milestone 2B2 Learning Notes — Secure Refresh Sessions & Token Rotation

This guide explains how Stagecraft keeps customers signed in securely across page reloads using opaque rotating refresh tokens, `HttpOnly` cookies, PostgreSQL row locks, and `Origin` CSRF checks.

---

## 1. Browser Cookies vs. `localStorage`
- **`localStorage`** is readable by *any* JavaScript running on the page. If an attacker ever injects XSS (malicious JavaScript), they can steal anything in `localStorage`. That is why Stagecraft stores the short-lived `accessToken` (`15m`) **only in React memory**.
- **Browser Cookies (`Set-Cookie`)** are automatically stored and attached by the browser on matching HTTP requests. When marked **`HttpOnly`**, JavaScript (`document.cookie`) **cannot** read the cookie at all.

## 2. `HttpOnly`, `Secure`, `SameSite=Lax`, and `Path`
In `apps/api/src/modules/auth/refresh-cookie.ts`:
- **`httpOnly: true`:** Blocks JavaScript from reading the refresh token, protecting it from XSS.
- **`secure: env.NODE_ENV === 'production'`:** In production (HTTPS), the browser only sends the cookie over encrypted HTTPS connections; in local HTTP development (`localhost`), it still works cleanly.
- **`sameSite: 'lax'`:** Prevents cross-site `POST` forms/requests from attaching the cookie, blocking most CSRF attacks.
- **Same-Site vs. Different-Origin Production Deployment:** `SameSite=Lax` requires the frontend and API to be **same-site** in production (same registrable domain, e.g. `stagecraft.com`), even though they can be **different origins** such as `https://app.stagecraft.com` and `https://api.stagecraft.com`. Under that setup:
  - **`CORS_ORIGIN`:** Allows `https://app.stagecraft.com` to read responses from `https://api.stagecraft.com` and use `credentials: 'include'`.
  - **Cookie Host & `Path`:** Leaving `domain` unset scopes the cookie strictly to the API host (`api.stagecraft.com`) and `path: '/api/auth'` restricts it to auth endpoints.
  - **`credentials: 'include'`:** Required on frontend `fetch()` calls to `/api/auth/*` so the browser attaches the `HttpOnly` cookie cross-origin (same-site) and accepts `Set-Cookie`.
  - **`HTTPS` & `Secure`:** In production (`NODE_ENV === 'production'`), `secure: true` ensures the browser only transmits the cookie over HTTPS.
- **`path: '/api/auth'`:** The browser only attaches the refresh cookie to `/api/auth/*` requests—never to `/api/events` or `/api/health`.

## 3. Access Tokens vs. Refresh Tokens
- **Access Token (JWT, `15m`):** Short-lived, stateless, held in memory, sent in `Authorization: Bearer <token>`. Fast to verify on every protected API call without hitting PostgreSQL.
- **Refresh Token (Opaque random bytes, `7 days`):** Long-lived, stateful (tracked in PostgreSQL `refresh_sessions`), stored in an `HttpOnly` cookie, used **only** to obtain a fresh access token (`POST /api/auth/refresh`) or end a session (`POST /api/auth/logout`).

## 4. Why Refresh Tokens Are Opaque Random Values (Not JWTs)
A JWT cannot be individually revoked without a blacklist, and it carries claims inside the token. An **opaque token** (`crypto.randomBytes(48).toString('base64url')` — 384 bits of cryptographic randomness) has **zero** embedded meaning; it is simply a secret key that maps to a `refresh_sessions` row in PostgreSQL, so we can rotate, track, and revoke it immediately.

## 5. SHA-256 and Why We Store Only the Hash
Before storing or looking up a refresh token in `refresh_sessions`, `hashRefreshToken()` computes its **SHA-256** hex digest (`crypto.createHash('sha256').update(rawToken).digest('hex')`). Even if someone reads a database backup of `refresh_sessions`, they only see hashes—they cannot reconstruct the raw cookie tokens.

## 6. Session Families, Token Rotation & Reuse Detection
- Every `POST /api/auth/register` or `POST /api/auth/login` creates a **new `familyId`** (UUID). Logging in on a laptop and a phone creates **two independent families**—logging out or revoking one never affects the other.
- On `POST /api/auth/refresh`:
  1. The current token is marked `revoked_at = NOW()` and `replaced_by_id = newSession.id`.
  2. A brand-new token is issued in the **same `familyId`**.
- **Reuse Detection:** If an attacker (or buggy client) replays an **already consumed** token (`replaced_by_id IS NOT NULL`), Stagecraft immediately revokes **every** session in that `familyId` and returns `401 REFRESH_TOKEN_REUSED`. Meanwhile, a random invalid token (`NOT_FOUND`) returns `401` without revoking any real session.

## 7. Database Transactions & Concurrent Refresh Requests
In `apps/api/src/modules/auth/refresh-session.service.ts` → `rotateRefreshSession()`:
- Two browser tabs might call `POST /api/auth/refresh` at the exact same millisecond with the same cookie.
- Inside `prisma.$transaction`, we run `SELECT ... FROM refresh_sessions WHERE token_hash = $1 FOR UPDATE`.
- PostgreSQL locks that row exclusively: Request 1 rotates it and commits; Request 2 waits until Request 1 commits, then sees `replaced_by_id IS NOT NULL`, revokes the family, commits that revocation, and returns `401 REFRESH_TOKEN_REUSED` **after** the transaction commits (so the revocation is never rolled back!).
- **What Happens When Two Legitimate Tabs Race:** If two tabs accidentally submit the same refresh cookie simultaneously, Request 1 wins and rotates the token, and Request 2 triggers reuse detection and revokes the family (forcing a clean re-login). We intentionally **do not** weaken reuse detection for convenience; instead, the frontend API client should share a single in-flight refresh promise per tab.
- **Logout vs. Refresh Race:** `revokeRefreshSessionByToken()` also locks the row `FOR UPDATE` and revokes the entire `family_id`, so even if a concurrent `/refresh` finishes a split-second before `/logout`, `/logout` still revokes the newly created successor session.

## 8. CSRF Attacks & Origin Validation
Because browsers attach cookies automatically, a malicious website could try to trigger `POST /api/auth/logout` or `/refresh` from a victim's browser. In `apps/api/src/modules/auth/origin.middleware.ts`, `requireTrustedOrigin` checks `Origin` (or `Referer` origin) against `env.CORS_ORIGIN` and rejects untrusted origins with `403 UNTRUSTED_ORIGIN`. **CORS alone is not enough** because CORS only hides responses from JS, whereas `requireTrustedOrigin` blocks the state-changing request before it executes.

## 9. Tracing Requests Through the Code
- **Register / Login (`auth.routes.ts`):** `requireTrustedOrigin` → validate body → `registerCustomer()` / `loginUser()` → `createRefreshSession(user.id)` → `setRefreshCookie(res, rawToken, expiresAt)` → return `{ accessToken, tokenType, expiresIn, user }`.
- **Refresh (`POST /api/auth/refresh`):** `requireTrustedOrigin` → read `req.cookies.stagecraft_refresh` → `rotateRefreshSession(rawToken)` → set new cookie + return new `accessToken` (or clear cookie on error).
- **Logout (`POST /api/auth/logout`):** `requireTrustedOrigin` → `revokeRefreshSessionByToken(rawToken)` (idempotent) → `clearRefreshCookie(res)` → `200 { loggedOut: true }`.

## 10. Inspecting Cookies & Debugging
- **Chrome DevTools → Application → Cookies:** Check `stagecraft_refresh` has `HttpOnly = ✓`, `SameSite = Lax`, `Path = /api/auth`.
- **Run all tests:** `npm test --workspace=@stagecraft/api`
- **Common failures:**
  - `403 UNTRUSTED_ORIGIN`: Frontend origin doesn't match `CORS_ORIGIN` in `.env`.
  - `401 MISSING_REFRESH_TOKEN`: Request was sent without `credentials: 'include'` or outside `/api/auth` path.
  - `401 REFRESH_TOKEN_REUSED`: An old rotated token was sent twice (e.g., two tabs raced or a token was replayed).
