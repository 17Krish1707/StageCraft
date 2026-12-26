import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { booleanFlagSchema, env } from '../config/env.js';

describe('Portfolio single-service mode flags & SPA serving', () => {
  let tmpDir = '';

  beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stagecraft-spa-test-'));
    fs.writeFileSync(path.join(tmpDir, 'index.html'), '<!doctype html><html><body>Stagecraft SPA</body></html>');
    fs.mkdirSync(path.join(tmpDir, 'assets'));
    fs.writeFileSync(path.join(tmpDir, 'assets', 'app.js'), 'console.log("ok");');
  });

  afterAll(() => {
    if (tmpDir) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('defaults SERVE_STATIC_WEB and ENABLE_EMBEDDED_WORKERS to false and rejects invalid values', () => {
    expect(booleanFlagSchema.parse(undefined)).toBe(false);
    expect(booleanFlagSchema.parse('false')).toBe(false);
    expect(booleanFlagSchema.parse('true')).toBe(true);
    expect(booleanFlagSchema.parse(' TRUE ')).toBe(true);
    expect(env.SERVE_STATIC_WEB).toBe(false);
    expect(env.ENABLE_EMBEDDED_WORKERS).toBe(false);

    for (const bad of ['', '1', '0', 'yes', 'no', 'invalid']) {
      expect(booleanFlagSchema.safeParse(bad).success, `expected "${bad}" to fail`).toBe(false);
    }
  });

  it('keeps API-only 404 behavior when serveStaticWeb is false', async () => {
    const app = createApp({ serveStaticWeb: false, staticWebDir: tmpDir });
    const res = await request(app).get('/events/some-show');
    expect(res.status).toBe(404);
    expect(res.body.error).toBe('NOT_FOUND');
  });

  it('serves static assets and SPA fallback while preserving JSON 404 for unknown /api routes', async () => {
    const app = createApp({ serveStaticWeb: true, staticWebDir: tmpDir });

    const rootRes = await request(app).get('/');
    expect(rootRes.status).toBe(200);
    expect(rootRes.text).toContain('Stagecraft SPA');

    const spaRouteRes = await request(app).get('/events/tansen-in-blue');
    expect(spaRouteRes.status).toBe(200);
    expect(spaRouteRes.text).toContain('Stagecraft SPA');

    const assetRes = await request(app).get('/assets/app.js');
    expect(assetRes.status).toBe(200);
    expect(assetRes.text).toContain('console.log("ok")');

    const api404 = await request(app).get('/api/does-not-exist');
    expect(api404.status).toBe(404);
    expect(api404.body.error).toBe('NOT_FOUND');
  });
});
