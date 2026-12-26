import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { env, trustProxyHopsSchema } from '../config/env.js';
import { createRateLimitStore } from '../shared/rate-limiter.js';

describe('M7.3A — TRUST_PROXY_HOPS validation and Express trust proxy behavior', () => {
  it('defaults TRUST_PROXY_HOPS to 0 when unset and keeps local Express default disabled', () => {
    expect(trustProxyHopsSchema.parse(undefined)).toBe(0);
    expect(env.TRUST_PROXY_HOPS).toBe(0);

    const app = createApp();
    expect(app.get('trust proxy')).toBe(false);
  });

  it('accepts valid non-negative integer strings and rejects invalid values strictly', () => {
    expect(trustProxyHopsSchema.parse('0')).toBe(0);
    expect(trustProxyHopsSchema.parse('1')).toBe(1);
    expect(trustProxyHopsSchema.parse('2')).toBe(2);
    expect(trustProxyHopsSchema.parse(' 3 ')).toBe(3);

    for (const invalid of ['', '   ', '-1', '1.5', 'true', 'false', 'loopback', '0x1', '1e2', 'abc']) {
      const result = trustProxyHopsSchema.safeParse(invalid);
      expect(result.success, `expected "${invalid}" to fail validation`).toBe(false);
    }
  });

  it('rejects invalid programmatic trustProxyHops values in createApp()', () => {
    expect(() => createApp({ trustProxyHops: -1 })).toThrow(/Invalid trustProxyHops/);
    expect(() => createApp({ trustProxyHops: 1.5 })).toThrow(/Invalid trustProxyHops/);
    expect(() => createApp({ trustProxyHops: Number.NaN })).toThrow(/Invalid trustProxyHops/);
  });

  it('ignores X-Forwarded-For when TRUST_PROXY_HOPS=0 so spoofed headers cannot bypass IP rate limits', async () => {
    const store = createRateLimitStore();
    const app = createApp({
      trustProxyHops: 0,
      rateLimitStore: store,
      rateLimitPolicies: {
        authIp: { limit: 1, windowMs: 60_000 },
      },
    });

    // First request consumes the single socket-IP allowance.
    const first = await request(app)
      .post('/api/auth/login')
      .set('X-Forwarded-For', '203.0.113.10')
      .send({});
    expect(first.status).not.toBe(429);

    // Changing X-Forwarded-For must NOT create a new bucket when 0 hops are trusted.
    const second = await request(app)
      .post('/api/auth/login')
      .set('X-Forwarded-For', '198.51.100.25')
      .send({});
    expect(second.status).toBe(429);
    expect(second.body.error).toBe('RATE_LIMIT_EXCEEDED');
  });

  it('resolves client IP through exactly 1 proxy hop and ignores spoofed leftmost X-Forwarded-For entries', async () => {
    const store = createRateLimitStore();
    const app = createApp({
      trustProxyHops: 1,
      rateLimitStore: store,
      rateLimitPolicies: {
        authIp: { limit: 1, windowMs: 60_000 },
      },
    });
    expect(app.get('trust proxy')).toBe(1);

    // Proxy appends the real client IP (203.0.113.10) as the rightmost entry.
    // Client A sends a spoofed prefix (10.0.0.1); Express with 1 trusted hop MUST
    // resolve req.ip to 203.0.113.10.
    const clientAFirst = await request(app)
      .post('/api/auth/login')
      .set('X-Forwarded-For', '10.0.0.1, 203.0.113.10')
      .send({});
    expect(clientAFirst.status).not.toBe(429);

    // Client A tries to bypass the limit by changing only the spoofed leftmost entry.
    // Because the proxy appended 203.0.113.10 last, it MUST still hit the same bucket (429).
    const clientASpoofed = await request(app)
      .post('/api/auth/login')
      .set('X-Forwarded-For', '192.0.2.99, 203.0.113.10')
      .send({});
    expect(clientASpoofed.status).toBe(429);
    expect(clientASpoofed.body.error).toBe('RATE_LIMIT_EXCEEDED');

    // A genuinely different client IP (198.51.100.20) appended by the proxy gets its own bucket.
    const clientBFirst = await request(app)
      .post('/api/auth/login')
      .set('X-Forwarded-For', '198.51.100.20')
      .send({});
    expect(clientBFirst.status).not.toBe(429);
  });
});
