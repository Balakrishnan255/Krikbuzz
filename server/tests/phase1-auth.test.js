import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import jwt from 'jsonwebtoken';
import express from 'express';
import { config } from '../src/config.js';
import { pool } from '../src/db/pool.js';
import { runMigrations } from '../src/db/migrate.js';
import { seedDatabase } from '../src/db/seed.js';
import { createApp } from '../src/app.js';
import { requireAdmin } from '../src/middleware/auth.js';

let server;
let baseUrl;

async function req(path, options = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}

describe('Phase 1: Database & Auth', () => {
  before(async () => {
    await runMigrations();
    await seedDatabase();
    await pool.query("DELETE FROM users WHERE role = 'fan'");

    const app = createApp();
    // Add a temporary admin-only test route before the catch-all 404? Instead mount on wrapper:
    const wrapper = express();
    wrapper.get('/api/_test/admin', requireAdmin, (_req, res) => {
      res.json({ ok: true });
    });
    wrapper.use(app);

    server = http.createServer(wrapper);
    await new Promise((resolve) => server.listen(0, resolve));
    const { port } = server.address();
    baseUrl = `http://127.0.0.1:${port}`;
  });

  after(async () => {
    await pool.query("DELETE FROM users WHERE role = 'fan'");
    await new Promise((resolve) => server.close(resolve));
    await pool.end();
  });

  it('GET /api/health returns {"status":"ok"}', async () => {
    const res = await req('/api/health');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { status: 'ok' });
  });

  it('GET /health returns 200 OK for uptime monitors', async () => {
    const res = await req('/health');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, {
      status: 'OK',
      message: 'Krikbuzz backend is running',
    });
  });

  it('signup always creates a fan even if role=admin is passed, and hashes password', async () => {
    const res = await req('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify({
        email: 'Fan@Example.com',
        password: 'password123',
        name: 'Test Fan',
        role: 'admin',
      }),
    });

    assert.equal(res.status, 201);
    assert.equal(typeof res.body.token, 'string');
    assert.equal(res.body.user.email, 'fan@example.com');
    assert.equal(res.body.user.name, 'Test Fan');
    assert.equal(res.body.user.role, 'fan');

    const dbRow = await pool.query('SELECT password_hash, role FROM users WHERE email = $1', [
      'fan@example.com',
    ]);
    assert.equal(dbRow.rows[0].role, 'fan');
    assert.notEqual(dbRow.rows[0].password_hash, 'password123');
    assert.match(dbRow.rows[0].password_hash, /^\$2[aby]\$/);
  });

  it('signup rejects duplicate email with 409', async () => {
    const res = await req('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify({
        email: 'fan@example.com',
        password: 'password123',
        name: 'Duplicate Fan',
      }),
    });
    assert.equal(res.status, 409);
  });

  it('login succeeds with valid credentials and rejects bad password', async () => {
    const ok = await req('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'fan@example.com', password: 'password123' }),
    });
    assert.equal(ok.status, 200);
    assert.equal(typeof ok.body.token, 'string');
    assert.equal(ok.body.user.role, 'fan');

    const bad = await req('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'fan@example.com', password: 'wrong' }),
    });
    assert.equal(bad.status, 401);
  });

  it('seeded admin can log in and access admin-only routes; fan gets 403', async () => {
    const adminLogin = await req('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({
        email: config.adminEmail,
        password: config.adminPassword,
      }),
    });
    assert.equal(adminLogin.status, 200);
    assert.equal(adminLogin.body.user.role, 'admin');

    const adminOk = await req('/api/_test/admin', {
      headers: { Authorization: `Bearer ${adminLogin.body.token}` },
    });
    assert.equal(adminOk.status, 200);

    const fanLogin = await req('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'fan@example.com', password: 'password123' }),
    });
    const fanDenied = await req('/api/_test/admin', {
      headers: { Authorization: `Bearer ${fanLogin.body.token}` },
    });
    assert.equal(fanDenied.status, 403);
  });

  it('rejects missing and expired tokens with 401', async () => {
    const missing = await req('/api/auth/me');
    assert.equal(missing.status, 401);

    const expired = jwt.sign(
      { sub: '1', email: 'fan@example.com', name: 'Test Fan', role: 'fan' },
      config.jwtSecret,
      { expiresIn: -10 }
    );
    const expiredRes = await req('/api/auth/me', {
      headers: { Authorization: `Bearer ${expired}` },
    });
    assert.equal(expiredRes.status, 401);
  });

  it('seeds demo match idempotently', async () => {
    await seedDatabase();
    const { rows } = await pool.query("SELECT id, game_no, innings, status FROM matches WHERE id = 'demo'");
    assert.equal(rows.length, 1);
    assert.ok(rows[0].game_no >= 1);
    assert.ok(rows[0].innings === 1 || rows[0].innings === 2);
  });
});
