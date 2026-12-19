import argon2 from 'argon2';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { disconnectPrisma, prisma } from '../config/prisma.js';
import { hashPassword } from '../modules/auth/auth.service.js';
import { provisionOrganizerAccount } from '../modules/auth/provision-organizer.js';

const app = createApp();
const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const createdEmails: string[] = [];

function makeTestEmail(label: string): string {
  const email = `m2b3-${label}-${runId}@stagecraft.local`;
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

describe('Milestone 2B3 — RBAC & Secure Organizer Provisioning', () => {
  it('1. returns 401 when accessing /api/organizer/me or /api/admin/me unauthenticated', async () => {
    const orgRes = await request(app).get('/api/organizer/me');
    expect(orgRes.status).toBe(401);
    expect(orgRes.body.error).toBe('UNAUTHORIZED');

    const adminRes = await request(app).get('/api/admin/me');
    expect(adminRes.status).toBe(401);
    expect(adminRes.body.error).toBe('UNAUTHORIZED');
  });

  it('2 & 6. returns 403 when a CUSTOMER attempts /api/organizer/me even with forged role in headers, query, or body', async () => {
    const email = makeTestEmail('cust-forged');
    const reg = await request(app)
      .post('/api/auth/register')
      .send({ name: 'Normal Customer', email, password: 'CustomerPassword!123' });
    expect(reg.status).toBe(201);

    const token = reg.body.accessToken as string;

    const res = await request(app)
      .get('/api/organizer/me?role=ORGANIZER')
      .set('Authorization', `Bearer ${token}`)
      .set('x-user-role', 'ORGANIZER')
      .send({ role: 'ADMIN' });

    expect(res.status).toBe(403);
    expect(res.body.error).toBe('FORBIDDEN');
  });

  it('3 & 13. allows provisioned ORGANIZER on /api/organizer/me and omits sensitive fields', async () => {
    const email = makeTestEmail('org-ok');
    const password = 'OrganizerPassword!123';

    await provisionOrganizerAccount({
      name: 'Royal Opera Curator',
      email,
      password,
    });

    const loginRes = await request(app)
      .post('/api/auth/login')
      .send({ email, password });
    expect(loginRes.status).toBe(200);

    const meRes = await request(app)
      .get('/api/organizer/me')
      .set('Authorization', `Bearer ${loginRes.body.accessToken}`);

    expect(meRes.status).toBe(200);
    expect(meRes.body.user).toMatchObject({
      email,
      name: 'Royal Opera Curator',
      role: 'ORGANIZER',
    });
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

  it('4. enforces explicit ADMIN policy: ADMIN allowed on /organizer/me and /admin/me; ORGANIZER rejected on /admin/me', async () => {
    const orgEmail = makeTestEmail('org-vs-admin');
    const orgPassword = 'OrgPassword!123';
    await provisionOrganizerAccount({ name: 'Org User', email: orgEmail, password: orgPassword });

    const orgLogin = await request(app)
      .post('/api/auth/login')
      .send({ email: orgEmail, password: orgPassword });
    const orgAdminAttempt = await request(app)
      .get('/api/admin/me')
      .set('Authorization', `Bearer ${orgLogin.body.accessToken}`);
    expect(orgAdminAttempt.status).toBe(403);

    const adminEmail = makeTestEmail('admin-ok');
    const adminPassword = 'AdminPassword!123';
    const adminHash = await hashPassword(adminPassword);
    await prisma.user.create({
      data: {
        name: 'Platform Admin',
        email: adminEmail,
        passwordHash: adminHash,
        role: 'ADMIN',
      },
    });

    const adminLogin = await request(app)
      .post('/api/auth/login')
      .send({ email: adminEmail, password: adminPassword });
    expect(adminLogin.status).toBe(200);

    const adminOnOrg = await request(app)
      .get('/api/organizer/me')
      .set('Authorization', `Bearer ${adminLogin.body.accessToken}`);
    expect(adminOnOrg.status).toBe(200);
    expect(adminOnOrg.body.user.role).toBe('ADMIN');

    const adminOnAdmin = await request(app)
      .get('/api/admin/me')
      .set('Authorization', `Bearer ${adminLogin.body.accessToken}`);
    expect(adminOnAdmin.status).toBe(200);
    expect(adminOnAdmin.body.user.role).toBe('ADMIN');
  });

  it('5. prevents public registration from self-promoting to ORGANIZER or ADMIN', async () => {
    const email = makeTestEmail('self-promote');
    const res = await request(app)
      .post('/api/auth/register')
      .send({
        name: 'Sneaky User',
        email,
        password: 'StrongPassword!123',
        role: 'ORGANIZER',
      });

    expect(res.status).toBe(201);
    expect(res.body.user.role).toBe('CUSTOMER');
  });

  it('7. authoritative DB role takes effect immediately even when existing JWT carries the previous role', async () => {
    const email = makeTestEmail('db-role-change');
    const password = 'RoleChange!123';

    await provisionOrganizerAccount({ name: 'Demoted Org', email, password });
    const loginRes = await request(app)
      .post('/api/auth/login')
      .send({ email, password });
    const staleOrganizerJwt = loginRes.body.accessToken as string;

    // Initially succeeds
    const beforeDemotion = await request(app)
      .get('/api/organizer/me')
      .set('Authorization', `Bearer ${staleOrganizerJwt}`);
    expect(beforeDemotion.status).toBe(200);

    // Demote user in PostgreSQL while the 15m JWT still says role: 'ORGANIZER'
    await prisma.user.update({
      where: { email },
      data: { role: 'CUSTOMER' },
    });

    const afterDemotion = await request(app)
      .get('/api/organizer/me')
      .set('Authorization', `Bearer ${staleOrganizerJwt}`);
    expect(afterDemotion.status).toBe(403);
    expect(afterDemotion.body.error).toBe('FORBIDDEN');
  });

  it('8. public health routes remain accessible without authentication', async () => {
    const health = await request(app).get('/api/health');
    expect(health.status).toBe(200);

    const dbHealth = await request(app).get('/api/health/db');
    expect(dbHealth.status).toBe(200);
  });

  it('9, 10, 12. provisioning creates Argon2id ORGANIZER, is safe to rerun, and never overwrites existing password', async () => {
    const email = makeTestEmail('provision-idempotent');
    const originalPassword = 'InitialOrgSecret!123';
    const differentPassword = 'DifferentOrgSecret!999';

    const first = await provisionOrganizerAccount({
      name: '  Stagecraft Curator  ',
      email: `  ${email.toUpperCase()}  `,
      password: originalPassword,
    });

    expect(first.outcome).toBe('CREATED');
    expect(first.user.email).toBe(email);
    expect(first.user.role).toBe('ORGANIZER');

    const dbRow = await prisma.user.findUnique({
      where: { email },
      select: { passwordHash: true },
    });
    expect(dbRow!.passwordHash.startsWith('$argon2id$')).toBe(true);
    expect(await argon2.verify(dbRow!.passwordHash, originalPassword)).toBe(true);

    // Rerun with a different password -> must NOT overwrite the existing password
    const second = await provisionOrganizerAccount({
      name: 'Stagecraft Curator',
      email,
      password: differentPassword,
    });

    expect(second.outcome).toBe('UNCHANGED');
    expect(second.user.id).toBe(first.user.id);

    const originalLogin = await request(app)
      .post('/api/auth/login')
      .send({ email, password: originalPassword });
    expect(originalLogin.status).toBe(200);

    const overwrittenLogin = await request(app)
      .post('/api/auth/login')
      .send({ email, password: differentPassword });
    expect(overwrittenLogin.status).toBe(401);
  });

  it('11. provisioning rejects an existing CUSTOMER email without promoting it', async () => {
    const email = makeTestEmail('conflict-customer');
    await request(app)
      .post('/api/auth/register')
      .send({ name: 'Existing Customer', email, password: 'CustomerPassword!123' });

    await expect(
      provisionOrganizerAccount({
        name: 'Attempted Promotion',
        email,
        password: 'OrgPassword!123',
      }),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: 'ROLE_CONFLICT',
    });

    const dbUser = await prisma.user.findUnique({
      where: { email },
      select: { role: true },
    });
    expect(dbUser!.role).toBe('CUSTOMER');
  });

  it('14. rejects a deleted database user with 401 even if their JWT is still valid', async () => {
    const email = makeTestEmail('deleted-user');
    const password = 'DeletedUser!123';

    const provisioned = await provisionOrganizerAccount({
      name: 'Temp Organizer',
      email,
      password,
    });
    const loginRes = await request(app)
      .post('/api/auth/login')
      .send({ email, password });
    const token = loginRes.body.accessToken as string;

    await prisma.user.delete({ where: { id: provisioned.user.id } });

    const res = await request(app)
      .get('/api/organizer/me')
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(401);
    expect(res.body.error).toBe('UNAUTHORIZED');
  });

  it('15. simultaneous provisioning calls handle unique-constraint races without duplicate accounts or password overwrites', async () => {
    const email = makeTestEmail('concurrent-provision');
    const firstPassword = 'FirstOrgPassword!123';
    const secondPassword = 'SecondOrgPassword!456';

    const results = await Promise.all([
      provisionOrganizerAccount({ name: 'Race Org', email, password: firstPassword }),
      provisionOrganizerAccount({ name: 'Race Org', email, password: secondPassword }),
      provisionOrganizerAccount({ name: 'Race Org', email, password: secondPassword }),
    ]);

    const createdCount = results.filter((r) => r.outcome === 'CREATED').length;
    const unchangedCount = results.filter((r) => r.outcome === 'UNCHANGED').length;

    expect(createdCount).toBe(1);
    expect(unchangedCount).toBe(2);

    const matchingUsers = await prisma.user.findMany({
      where: { email },
      select: { id: true, role: true },
    });
    expect(matchingUsers).toHaveLength(1);
    expect(matchingUsers[0].role).toBe('ORGANIZER');
  });
});
