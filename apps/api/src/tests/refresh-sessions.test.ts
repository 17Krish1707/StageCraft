import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { env } from '../config/env.js';
import { disconnectPrisma, prisma } from '../config/prisma.js';
import { REFRESH_COOKIE_NAME } from '../modules/auth/refresh-cookie.js';
import { hashRefreshToken } from '../modules/auth/refresh-session.service.js';

const app = createApp({
  rateLimitPolicies: {
    authIp: { limit: 1000, windowMs: 60_000 },
  },
});
const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const createdEmails: string[] = [];
const trustedOrigin = env.CORS_ORIGIN.split(',')[0].trim();

function makeTestEmail(label: string): string {
  const email = `m2b2-${label}-${runId}@stagecraft.local`;
  createdEmails.push(email);
  return email;
}

function extractCookieValue(setCookieHeader: string[] | string | undefined, name: string): string | null {
  if (!setCookieHeader) return null;
  const list = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
  const prefix = `${name}=`;
  const match = list.find((c) => c.startsWith(prefix));
  if (!match) return null;
  return match.slice(prefix.length).split(';')[0] ?? null;
}

function extractRawSetCookie(setCookieHeader: string[] | string | undefined, name: string): string | null {
  if (!setCookieHeader) return null;
  const list = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
  return list.find((c) => c.startsWith(`${name}=`)) ?? null;
}

afterAll(async () => {
  if (createdEmails.length > 0) {
    await prisma.user.deleteMany({
      where: {
        email: { in: createdEmails },
      },
    });
  }
  await disconnectPrisma();
});

describe('Milestone 2B2 — Refresh sessions, rotation, cookies & Origin CSRF', () => {
  it('1, 3, 4. registration creates a refresh session, sets HttpOnly SameSite=Lax cookie, hides token from JSON, and stores only SHA-256 hash', async () => {
    const email = makeTestEmail('reg-session');
    const res = await request(app)
      .post('/api/auth/register')
      .set('Origin', trustedOrigin)
      .send({ name: 'Riya Kapoor', email, password: 'StrongPassword!123' });

    expect(res.status).toBe(201);
    expect(JSON.stringify(res.body)).not.toContain('refreshToken');

    const rawCookie = extractRawSetCookie(res.headers['set-cookie'], REFRESH_COOKIE_NAME);
    const tokenValue = extractCookieValue(res.headers['set-cookie'], REFRESH_COOKIE_NAME);

    expect(rawCookie).not.toBeNull();
    expect(rawCookie).toContain('HttpOnly');
    expect(rawCookie).toContain('SameSite=Lax');
    expect(rawCookie).toContain('Path=/api/auth');
    expect(tokenValue).toBeTruthy();
    expect(JSON.stringify(res.body)).not.toContain(tokenValue!);

    const expectedHash = hashRefreshToken(tokenValue!);
    const sessions = await prisma.refreshSession.findMany({
      where: { userId: res.body.user.id },
    });

    expect(sessions).toHaveLength(1);
    expect(sessions[0].tokenHash).toBe(expectedHash);
    expect(sessions[0].tokenHash).not.toBe(tokenValue);
    expect(sessions[0].revokedAt).toBeNull();
    expect(sessions[0].replacedById).toBeNull();
  });

  it('2 & 14. login creates independent session families for multiple devices and stays isolated', async () => {
    const email = makeTestEmail('multi-device');
    const password = 'DevicePassword!123';

    const reg = await request(app)
      .post('/api/auth/register')
      .send({ name: 'Multi Device', email, password });
    expect(reg.status).toBe(201);

    const loginA = await request(app)
      .post('/api/auth/login')
      .send({ email, password });
    const loginB = await request(app)
      .post('/api/auth/login')
      .send({ email, password });

    const tokenA = extractCookieValue(loginA.headers['set-cookie'], REFRESH_COOKIE_NAME)!;
    const tokenB = extractCookieValue(loginB.headers['set-cookie'], REFRESH_COOKIE_NAME)!;
    expect(tokenA).not.toBe(tokenB);

    const sessionA = await prisma.refreshSession.findUnique({
      where: { tokenHash: hashRefreshToken(tokenA) },
    });
    const sessionB = await prisma.refreshSession.findUnique({
      where: { tokenHash: hashRefreshToken(tokenB) },
    });

    expect(sessionA!.familyId).not.toBe(sessionB!.familyId);

    // Rotate A, then replay old tokenA to trigger familyA revocation
    const rotA = await request(app)
      .post('/api/auth/refresh')
      .set('Cookie', `${REFRESH_COOKIE_NAME}=${tokenA}`);
    expect(rotA.status).toBe(200);

    const replayA = await request(app)
      .post('/api/auth/refresh')
      .set('Cookie', `${REFRESH_COOKIE_NAME}=${tokenA}`);
    expect(replayA.status).toBe(401);
    expect(replayA.body.error).toBe('REFRESH_TOKEN_REUSED');

    // Device B remains completely unaffected and can still refresh!
    const rotB = await request(app)
      .post('/api/auth/refresh')
      .set('Cookie', `${REFRESH_COOKIE_NAME}=${tokenB}`);
    expect(rotB.status).toBe(200);
    expect(rotB.body.accessToken).toBeTypeOf('string');
  });

  it('5 & 6. valid refresh rotates the token, and old token reuse revokes the entire affected family', async () => {
    const email = makeTestEmail('rotate-reuse');
    const reg = await request(app)
      .post('/api/auth/register')
      .send({ name: 'Rotate User', email, password: 'RotatePassword!123' });

    const token1 = extractCookieValue(reg.headers['set-cookie'], REFRESH_COOKIE_NAME)!;

    const refreshRes = await request(app)
      .post('/api/auth/refresh')
      .set('Origin', trustedOrigin)
      .set('Cookie', `${REFRESH_COOKIE_NAME}=${token1}`);

    expect(refreshRes.status).toBe(200);
    expect(refreshRes.body.accessToken).toBeTypeOf('string');
    const token2 = extractCookieValue(refreshRes.headers['set-cookie'], REFRESH_COOKIE_NAME)!;
    expect(token2).toBeTruthy();
    expect(token2).not.toBe(token1);
    expect(JSON.stringify(refreshRes.body)).not.toContain(token2);

    const row1 = await prisma.refreshSession.findUnique({
      where: { tokenHash: hashRefreshToken(token1) },
    });
    const row2 = await prisma.refreshSession.findUnique({
      where: { tokenHash: hashRefreshToken(token2) },
    });

    expect(row1!.revokedAt).not.toBeNull();
    expect(row1!.replacedById).toBe(row2!.id);
    expect(row2!.familyId).toBe(row1!.familyId);
    expect(row2!.revokedAt).toBeNull();

    // Reuse old token1 -> revokes entire family including token2
    const reuseRes = await request(app)
      .post('/api/auth/refresh')
      .set('Cookie', `${REFRESH_COOKIE_NAME}=${token1}`);
    expect(reuseRes.status).toBe(401);
    expect(reuseRes.body.error).toBe('REFRESH_TOKEN_REUSED');

    const row2AfterReuse = await prisma.refreshSession.findUnique({
      where: { id: row2!.id },
    });
    expect(row2AfterReuse!.revokedAt).not.toBeNull();

    // Token2 is now rejected too
    const useToken2 = await request(app)
      .post('/api/auth/refresh')
      .set('Cookie', `${REFRESH_COOKIE_NAME}=${token2}`);
    expect(useToken2.status).toBe(401);
  });

  it('7. invalid random refresh tokens are rejected without revoking legitimate sessions', async () => {
    const email = makeTestEmail('random-token');
    const reg = await request(app)
      .post('/api/auth/register')
      .send({ name: 'Random Check', email, password: 'RandomPassword!123' });

    const validToken = extractCookieValue(reg.headers['set-cookie'], REFRESH_COOKIE_NAME)!;

    const badRefresh = await request(app)
      .post('/api/auth/refresh')
      .set('Cookie', `${REFRESH_COOKIE_NAME}=completely-random-invalid-token`);
    expect(badRefresh.status).toBe(401);
    expect(badRefresh.body.error).toBe('INVALID_REFRESH_TOKEN');

    // Legitimate session still works
    const goodRefresh = await request(app)
      .post('/api/auth/refresh')
      .set('Cookie', `${REFRESH_COOKIE_NAME}=${validToken}`);
    expect(goodRefresh.status).toBe(200);
  });

  it('8. expired refresh sessions are rejected with 401', async () => {
    const email = makeTestEmail('expired');
    const reg = await request(app)
      .post('/api/auth/register')
      .send({ name: 'Expired User', email, password: 'ExpiredPassword!123' });

    const token = extractCookieValue(reg.headers['set-cookie'], REFRESH_COOKIE_NAME)!;
    await prisma.refreshSession.update({
      where: { tokenHash: hashRefreshToken(token) },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });

    const res = await request(app)
      .post('/api/auth/refresh')
      .set('Cookie', `${REFRESH_COOKIE_NAME}=${token}`);

    expect(res.status).toBe(401);
    expect(res.body.error).toBe('REFRESH_TOKEN_EXPIRED');
  });

  it('9, 10, 11. logout revokes the session, clears the cookie, and is safe to retry without access token', async () => {
    const email = makeTestEmail('logout');
    const reg = await request(app)
      .post('/api/auth/register')
      .send({ name: 'Logout User', email, password: 'LogoutPassword!123' });

    const token = extractCookieValue(reg.headers['set-cookie'], REFRESH_COOKIE_NAME)!;

    // Logout without Bearer access token, using only the refresh cookie
    const logout1 = await request(app)
      .post('/api/auth/logout')
      .set('Origin', trustedOrigin)
      .set('Cookie', `${REFRESH_COOKIE_NAME}=${token}`);

    expect(logout1.status).toBe(200);
    expect(logout1.body).toEqual({ loggedOut: true });

    const clearedCookie = extractRawSetCookie(logout1.headers['set-cookie'], REFRESH_COOKIE_NAME);
    expect(clearedCookie).not.toBeNull();
    expect(clearedCookie).toContain(`${REFRESH_COOKIE_NAME}=;`);
    expect(clearedCookie).toContain('Path=/api/auth');

    const dbSession = await prisma.refreshSession.findUnique({
      where: { tokenHash: hashRefreshToken(token) },
    });
    expect(dbSession!.revokedAt).not.toBeNull();

    // Retry logout with the same cookie & without cookie
    const logout2 = await request(app)
      .post('/api/auth/logout')
      .set('Cookie', `${REFRESH_COOKIE_NAME}=${token}`);
    expect(logout2.status).toBe(200);

    const logoutNoCookie = await request(app).post('/api/auth/logout');
    expect(logoutNoCookie.status).toBe(200);

    // Refreshing with logged-out token fails
    const refreshAfterLogout = await request(app)
      .post('/api/auth/refresh')
      .set('Cookie', `${REFRESH_COOKIE_NAME}=${token}`);
    expect(refreshAfterLogout.status).toBe(401);
  });

  it('12. untrusted Origin and Referer are rejected with 403 on cookie-mutating auth endpoints', async () => {
    const evilOrigin = 'https://evil-attacker.example';

    const reg = await request(app)
      .post('/api/auth/register')
      .set('Origin', evilOrigin)
      .send({ name: 'Evil', email: `evil-${runId}@stagecraft.local`, password: 'StrongPassword!123' });
    expect(reg.status).toBe(403);
    expect(reg.body.error).toBe('UNTRUSTED_ORIGIN');

    const login = await request(app)
      .post('/api/auth/login')
      .set('Origin', evilOrigin)
      .send({ email: 'a@b.com', password: 'StrongPassword!123' });
    expect(login.status).toBe(403);

    const refresh = await request(app)
      .post('/api/auth/refresh')
      .set('Origin', evilOrigin);
    expect(refresh.status).toBe(403);

    const logout = await request(app)
      .post('/api/auth/logout')
      .set('Referer', `${evilOrigin}/steal`);
    expect(logout.status).toBe(403);
  });

  it('13. missing refresh cookie is handled safely with 401', async () => {
    const res = await request(app)
      .post('/api/auth/refresh')
      .set('Origin', trustedOrigin);
    expect(res.status).toBe(401);
    expect(res.body.error).toBe('MISSING_REFRESH_TOKEN');
  });

  it('15. concurrent refresh attempts cannot create multiple valid successor tokens', async () => {
    const email = makeTestEmail('concurrent-refresh');
    const reg = await request(app)
      .post('/api/auth/register')
      .send({ name: 'Concurrent User', email, password: 'ConcurrentPassword!123' });

    const initialToken = extractCookieValue(reg.headers['set-cookie'], REFRESH_COOKIE_NAME)!;

    // Create an unrelated second device session that must stay active
    const otherLogin = await request(app)
      .post('/api/auth/login')
      .send({ email, password: 'ConcurrentPassword!123' });
    const otherToken = extractCookieValue(otherLogin.headers['set-cookie'], REFRESH_COOKIE_NAME)!;

    const results = await Promise.all(
      Array.from({ length: 8 }, () =>
        request(app)
          .post('/api/auth/refresh')
          .set('Cookie', `${REFRESH_COOKIE_NAME}=${initialToken}`),
      ),
    );

    const successes = results.filter((r) => r.status === 200);
    const failures = results.filter((r) => r.status === 401);

    expect(successes).toHaveLength(1);
    expect(failures).toHaveLength(7);

    // Inspect final PostgreSQL state of the raced family and unrelated family
    const racedInitial = await prisma.refreshSession.findUnique({
      where: { tokenHash: hashRefreshToken(initialToken) },
    });
    const racedFamilyRows = await prisma.refreshSession.findMany({
      where: { familyId: racedInitial!.familyId },
    });
    expect(racedFamilyRows).toHaveLength(2); // initial + exactly 1 successor
    expect(racedFamilyRows.every((r) => r.revokedAt !== null)).toBe(true);

    const otherSession = await prisma.refreshSession.findUnique({
      where: { tokenHash: hashRefreshToken(otherToken) },
    });
    expect(otherSession!.revokedAt).toBeNull();
  });

  it('18. concurrent logout and refresh race leaves zero active sessions in the family', async () => {
    const email = makeTestEmail('logout-refresh-race');
    const reg = await request(app)
      .post('/api/auth/register')
      .send({ name: 'Race Logout', email, password: 'RacePassword!123' });

    const token = extractCookieValue(reg.headers['set-cookie'], REFRESH_COOKIE_NAME)!;
    const initialSession = await prisma.refreshSession.findUnique({
      where: { tokenHash: hashRefreshToken(token) },
    });

    const [logoutRes, refreshRes] = await Promise.all([
      request(app)
        .post('/api/auth/logout')
        .set('Origin', trustedOrigin)
        .set('Cookie', `${REFRESH_COOKIE_NAME}=${token}`),
      request(app)
        .post('/api/auth/refresh')
        .set('Origin', trustedOrigin)
        .set('Cookie', `${REFRESH_COOKIE_NAME}=${token}`),
    ]);

    expect(logoutRes.status).toBe(200);
    expect(logoutRes.body).toEqual({ loggedOut: true });
    expect([200, 401]).toContain(refreshRes.status);

    // Regardless of which transaction won the lock first, zero active sessions remain in this family
    const familySessions = await prisma.refreshSession.findMany({
      where: { familyId: initialSession!.familyId },
    });
    expect(familySessions.length).toBeGreaterThanOrEqual(1);
    expect(familySessions.every((s) => s.revokedAt !== null)).toBe(true);
  });

  it('19. handles conflicting Origin and Referer headers according to policy', async () => {
    const evilOrigin = 'https://evil-attacker.example';

    // Untrusted Origin + trusted Referer -> rejected (Origin takes precedence)
    const untrustedOriginTrustedRef = await request(app)
      .post('/api/auth/refresh')
      .set('Origin', evilOrigin)
      .set('Referer', `${trustedOrigin}/login`);
    expect(untrustedOriginTrustedRef.status).toBe(403);
    expect(untrustedOriginTrustedRef.body.error).toBe('UNTRUSTED_ORIGIN');

    // Trusted Origin + untrusted Referer -> Origin passes (Referer is fallback only when Origin is absent)
    const trustedOriginUntrustedRef = await request(app)
      .post('/api/auth/refresh')
      .set('Origin', trustedOrigin)
      .set('Referer', `${evilOrigin}/page`);
    expect(trustedOriginUntrustedRef.status).toBe(401);
    expect(trustedOriginUntrustedRef.body.error).toBe('MISSING_REFRESH_TOKEN');

    // Absent Origin + untrusted Referer -> rejected via Referer fallback
    const absentOriginUntrustedRef = await request(app)
      .post('/api/auth/refresh')
      .set('Referer', `${evilOrigin}/page`);
    expect(absentOriginUntrustedRef.status).toBe(403);
    expect(absentOriginUntrustedRef.body.error).toBe('UNTRUSTED_ORIGIN');
  });

  it('17. public health routes remain accessible without authentication', async () => {
    const health = await request(app).get('/api/health');
    expect(health.status).toBe(200);

    const dbHealth = await request(app).get('/api/health/db');
    expect(dbHealth.status).toBe(200);
  });
});
