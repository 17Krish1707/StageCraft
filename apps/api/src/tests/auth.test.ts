import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { env } from '../config/env.js';
import { disconnectPrisma, prisma } from '../config/prisma.js';

const app = createApp({
  rateLimitPolicies: {
    authIp: { limit: 1000, windowMs: 60_000 },
  },
});
const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const createdEmails: string[] = [];

function makeTestEmail(label: string): string {
  const email = `m2b1-${label}-${runId}@stagecraft.local`;
  createdEmails.push(email);
  return email;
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

describe('Milestone 2B1 — Auth endpoints, Bearer middleware & CORS', () => {
  it('1. registers a new CUSTOMER with normalized email, proper name, and auto-issued accessToken', async () => {
    const rawEmail = `  Alice.${runId}@Example.COM  `;
    const normalizedEmail = rawEmail.trim().toLowerCase();
    createdEmails.push(normalizedEmail);

    const res = await request(app)
      .post('/api/auth/register')
      .send({
        name: '  Alice Rao  ',
        email: rawEmail,
        password: 'StrongPassword!123',
      });

    expect(res.status).toBe(201);
    expect(res.body.tokenType).toBe('Bearer');
    expect(res.body.accessToken).toBeTypeOf('string');
    expect(res.body.user).toMatchObject({
      email: normalizedEmail,
      name: 'Alice Rao',
      role: 'CUSTOMER',
    });
    expect(res.body.user.id).toBeTypeOf('string');
    expect(res.body.user.passwordHash).toBeUndefined();

    // Newly registered customer is immediately authenticated for /api/auth/me
    const meRes = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${res.body.accessToken}`);
    expect(meRes.status).toBe(200);
    expect(meRes.body.user.id).toBe(res.body.user.id);
  });

  it('2. rejects duplicate email registration with 409', async () => {
    const email = makeTestEmail('dup');

    const first = await request(app)
      .post('/api/auth/register')
      .send({ name: 'Dup User', email, password: 'StrongPassword!123' });
    expect(first.status).toBe(201);

    const second = await request(app)
      .post('/api/auth/register')
      .send({ name: 'Dup User 2', email: email.toUpperCase(), password: 'AnotherPassword!123' });
    expect(second.status).toBe(409);
    expect(second.body.error).toBe('EMAIL_ALREADY_REGISTERED');
  });

  it('3. rejects invalid registration input (missing name, bad email, short password) with 400', async () => {
    const missingName = await request(app)
      .post('/api/auth/register')
      .send({ email: `noname-${runId}@stagecraft.local`, password: 'StrongPassword!123' });
    expect(missingName.status).toBe(400);

    const badEmail = await request(app)
      .post('/api/auth/register')
      .send({ name: 'Bad Email', email: 'not-an-email', password: 'StrongPassword!123' });
    expect(badEmail.status).toBe(400);

    const shortPassword = await request(app)
      .post('/api/auth/register')
      .send({ name: 'Short Pw', email: `badpw-${runId}@stagecraft.local`, password: '123' });
    expect(shortPassword.status).toBe(400);
  });

  it('4. stores password as an Argon2id hash, never plaintext', async () => {
    const email = makeTestEmail('hash');
    const plainPassword = 'MySuperSecretPassword!99';

    const res = await request(app)
      .post('/api/auth/register')
      .send({ name: 'Hash Check', email, password: plainPassword });
    expect(res.status).toBe(201);

    const dbUser = await prisma.user.findUnique({
      where: { email },
      select: { passwordHash: true },
    });

    expect(dbUser).not.toBeNull();
    expect(dbUser!.passwordHash).not.toBe(plainPassword);
    expect(dbUser!.passwordHash.startsWith('$argon2id$')).toBe(true);
  });

  it('5. prevents public registration from assigning ORGANIZER or ADMIN roles', async () => {
    const organizerAttemptEmail = makeTestEmail('org-attempt');
    const adminAttemptEmail = makeTestEmail('admin-attempt');

    const orgRes = await request(app)
      .post('/api/auth/register')
      .send({
        name: 'Org Attempt',
        email: organizerAttemptEmail,
        password: 'StrongPassword!123',
        role: 'ORGANIZER',
      });

    expect(orgRes.status).toBe(201);
    expect(orgRes.body.user.role).toBe('CUSTOMER');

    const adminRes = await request(app)
      .post('/api/auth/register')
      .send({
        name: 'Admin Attempt',
        email: adminAttemptEmail,
        password: 'StrongPassword!123',
        role: 'ADMIN',
      });

    expect(adminRes.status).toBe(201);
    expect(adminRes.body.user.role).toBe('CUSTOMER');
  });

  it('6. logs in successfully and returns a short-lived JWT access token with sub and role', async () => {
    const email = makeTestEmail('login-ok');
    const password = 'LoginPassword!2026';

    await request(app)
      .post('/api/auth/register')
      .send({ name: 'Priya Sharma', email, password });

    const loginRes = await request(app)
      .post('/api/auth/login')
      .send({ email: `  ${email.toUpperCase()}  `, password });

    expect(loginRes.status).toBe(200);
    expect(loginRes.body.tokenType).toBe('Bearer');
    expect(loginRes.body.accessToken).toBeTypeOf('string');
    expect(loginRes.body.user).toMatchObject({
      email,
      name: 'Priya Sharma',
      role: 'CUSTOMER',
    });
    expect(loginRes.body.user.passwordHash).toBeUndefined();

    const decoded = jwt.verify(loginRes.body.accessToken, env.JWT_ACCESS_SECRET, {
      algorithms: ['HS256'],
    }) as jwt.JwtPayload;
    expect(decoded.sub).toBe(loginRes.body.user.id);
    expect(decoded.role).toBe('CUSTOMER');
    expect(decoded.exp).toBeTypeOf('number');
    expect(decoded.iat).toBeTypeOf('number');
    expect(decoded.exp! - decoded.iat!).toBeLessThanOrEqual(15 * 60);
  });

  it('7. returns generic 401 error for incorrect password', async () => {
    const email = makeTestEmail('wrong-pw');
    await request(app)
      .post('/api/auth/register')
      .send({ name: 'Wrong Pw', email, password: 'CorrectPassword!123' });

    const res = await request(app)
      .post('/api/auth/login')
      .send({ email, password: 'WrongPassword!123' });

    expect(res.status).toBe(401);
    expect(res.body.error).toBe('INVALID_CREDENTIALS');
  });

  it('8. returns generic 401 error for unknown email', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: `unknown-${runId}@stagecraft.local`, password: 'SomePassword!123' });

    expect(res.status).toBe(401);
    expect(res.body.error).toBe('INVALID_CREDENTIALS');
  });

  it('9. rejects /api/auth/me with 401 when access token is missing or header format is malformed', async () => {
    const missing = await request(app).get('/api/auth/me');
    expect(missing.status).toBe(401);
    expect(missing.body.error).toBe('UNAUTHORIZED');

    const wrongScheme = await request(app)
      .get('/api/auth/me')
      .set('Authorization', 'Basic abc123');
    expect(wrongScheme.status).toBe(401);
    expect(wrongScheme.body.error).toBe('UNAUTHORIZED');

    const extraSegments = await request(app)
      .get('/api/auth/me')
      .set('Authorization', 'Bearer token1 extraSegment');
    expect(extraSegments.status).toBe(401);
    expect(extraSegments.body.error).toBe('UNAUTHORIZED');
  });

  it('10. rejects /api/auth/me with 401 for malformed or expired access tokens', async () => {
    const malformed = await request(app)
      .get('/api/auth/me')
      .set('Authorization', 'Bearer not-a-valid-jwt');
    expect(malformed.status).toBe(401);
    expect(malformed.body.error).toBe('INVALID_TOKEN');

    const expiredToken = jwt.sign(
      { sub: '00000000-0000-0000-0000-000000000001', role: 'CUSTOMER' },
      env.JWT_ACCESS_SECRET,
      { algorithm: 'HS256', expiresIn: -10 },
    );

    const expired = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${expiredToken}`);
    expect(expired.status).toBe(401);
    expect(expired.body.error).toBe('INVALID_TOKEN');
  });

  it('11. returns authenticated user profile on /api/auth/me', async () => {
    const email = makeTestEmail('me-ok');
    const password = 'MeEndpointPassword!123';

    const regRes = await request(app)
      .post('/api/auth/register')
      .send({ name: 'Arjun Mehta', email, password });
    expect(regRes.status).toBe(201);

    const loginRes = await request(app)
      .post('/api/auth/login')
      .send({ email, password });
    expect(loginRes.status).toBe(200);

    const meRes = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${loginRes.body.accessToken}`);

    expect(meRes.status).toBe(200);
    expect(meRes.body.user).toMatchObject({
      id: regRes.body.user.id,
      email,
      name: 'Arjun Mehta',
      role: 'CUSTOMER',
    });
  });

  it('12. /api/auth/me never exposes passwordHash or refresh-token fields', async () => {
    const email = makeTestEmail('me-safe');
    const regRes = await request(app)
      .post('/api/auth/register')
      .send({ name: 'Safe Fields', email, password: 'SafePassword!123' });
    expect(regRes.status).toBe(201);

    const meRes = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${regRes.body.accessToken}`);

    expect(meRes.status).toBe(200);
    expect(Object.keys(meRes.body.user).sort()).toEqual([
      'createdAt',
      'email',
      'id',
      'name',
      'role',
    ]);
    expect(meRes.body.user.passwordHash).toBeUndefined();
    expect(meRes.body.user.refreshSessions).toBeUndefined();
  });

  it('13. allows configured CORS_ORIGIN and blocks arbitrary origins', async () => {
    const allowedOrigin = env.CORS_ORIGIN.split(',')[0].trim();

    const allowedRes = await request(app)
      .get('/api/health')
      .set('Origin', allowedOrigin);
    expect(allowedRes.status).toBe(200);
    expect(allowedRes.headers['access-control-allow-origin']).toBe(allowedOrigin);
    expect(allowedRes.headers['access-control-allow-credentials']).toBe('true');

    const blockedRes = await request(app)
      .get('/api/health')
      .set('Origin', 'https://untrusted-site.example');
    expect(blockedRes.status).toBe(200);
    expect(blockedRes.headers['access-control-allow-origin']).toBeUndefined();
  });
});
