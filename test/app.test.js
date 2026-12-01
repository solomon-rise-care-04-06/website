// Smoke tests: the app boots with no database and each audience's entry page loads.
// Run with: npm test   (vitest run: runs once and exits)
import { describe, it, expect } from 'vitest';
import request from 'supertest';
import app from '../app.js';

describe('smoke', () => {
  it('health check returns ok', async () => {
    const res = await request(app).get('/healthz');
    expect(res.status).toBe(200);
  });

  it('public home page loads', async () => {
    const res = await request(app).get('/');
    expect(res.status).toBe(200);
    expect(res.text).toContain('Solomon Rise');
  });

  it('admin redirects to login when signed out', async () => {
    const res = await request(app).get('/admin');
    expect(res.status).toBe(302);
    expect(res.headers.location).toMatch(/^\/admin\/login/);
  });

  it('field app shell loads', async () => {
    // /field redirects to /field/ so the service worker scope always matches.
    const res = await request(app).get('/field/');
    expect(res.status).toBe(200);
  });

  it('unknown pages return 404', async () => {
    const res = await request(app).get('/no-such-page');
    expect(res.status).toBe(404);
  });
});
