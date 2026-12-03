// GET /healthz/db (lib/db-health.js): the database check for people and
// monitoring. The load balancer's /healthz must stay database-free.
import { afterEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createRequire } from 'module';
import app from '../app.js';
import { describeDb } from './helpers/db.js';

const require = createRequire(import.meta.url);
const { createDbHealth, dbHealthHandler } = require('../lib/db-health.js');
const requireHttps = require('../middleware/requireHttps.js');

// A tiny app around the handler, with a fake pool.
const appWith = (isDbUp) => express().get('/healthz/db', dbHealthHandler(isDbUp));
const fakePool = (query) => ({ query: vi.fn(query) });

afterEach(() => { vi.useRealTimers(); });

describe('/healthz/db', () => {
  it('200 {"db":"ok"} when SELECT 1 answers', async () => {
    const pool = fakePool(async () => ({ rows: [{ '?column?': 1 }] }));
    const res = await request(appWith(createDbHealth({ getPool: () => pool }))).get('/healthz/db');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ db: 'ok' });
    expect(res.headers['cache-control']).toBe('no-store');
    expect(pool.query).toHaveBeenCalledWith({ text: 'SELECT 1', query_timeout: 2000 });
  });

  it('503 {"db":"down"} when the query fails, with no error details', async () => {
    const pool = fakePool(async () => { throw new Error('password authentication failed for user "srca_app" at db.internal'); });
    const res = await request(appWith(createDbHealth({ getPool: () => pool }))).get('/healthz/db');
    expect(res.status).toBe(503);
    expect(res.text).toBe('{"db":"down"}');
  });

  it('503 when there is no database configured at all', async () => {
    const res = await request(appWith(createDbHealth({ getPool: () => null }))).get('/healthz/db');
    expect(res.status).toBe(503);
  });

  it('a hung database answers "down" after 2 seconds instead of hanging', async () => {
    vi.useFakeTimers();
    const pool = fakePool(() => new Promise(() => {}));   // never answers
    const isDbUp = createDbHealth({ getPool: () => pool });
    const result = isDbUp();
    await vi.advanceTimersByTimeAsync(1999);
    let settled = false;
    result.then(() => { settled = true; });
    await Promise.resolve();
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toBe(false);
  });

  it('caches the answer for 10 seconds and shares a check already running', async () => {
    let clock = 0;
    const pool = fakePool(async () => ({ rows: [] }));
    const isDbUp = createDbHealth({ getPool: () => pool, now: () => clock });
    await Promise.all([isDbUp(), isDbUp(), isDbUp()]);   // three at once: one query
    expect(pool.query).toHaveBeenCalledTimes(1);
    clock = 9_999;
    await isDbUp();
    expect(pool.query).toHaveBeenCalledTimes(1);
    clock = 10_000;
    await isDbUp();
    expect(pool.query).toHaveBeenCalledTimes(2);
  });

  it('/healthz (the load balancer check) still says ok whatever the database does', async () => {
    const res = await request(app).get('/healthz');
    expect(res.status).toBe(200);
    expect(res.text).toBe('ok');
  });

  it('requireHttps still lets the load balancer reach /healthz over plain HTTP', () => {
    const old = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const call = (path) => {
        const res = { redirect: vi.fn() };
        const next = vi.fn();
        requireHttps({ path, originalUrl: path, get: (h) => (h === 'x-forwarded-proto' ? 'http' : 'www.solomonrisecare.com') }, res, next);
        return { redirected: res.redirect.mock.calls.length > 0, passed: next.mock.calls.length > 0 };
      };
      expect(call('/healthz')).toEqual({ redirected: false, passed: true });
      expect(call('/admin')).toEqual({ redirected: true, passed: false });
    } finally {
      process.env.NODE_ENV = old;
    }
  });
});

describeDb('/healthz/db on the test database', () => {
  it('answers ok through the real app', async () => {
    const res = await request(app).get('/healthz/db');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ db: 'ok' });
  });
});
