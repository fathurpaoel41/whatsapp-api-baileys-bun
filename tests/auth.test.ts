import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';
import { env } from '../src/config/env.ts';
import {
  createDashboardSessionToken,
  DASHBOARD_SESSION_COOKIE,
  verifyDashboardCredentials,
  verifyDashboardSessionToken,
} from '../src/services/dashboard-auth.service.ts';
import {
  DEFAULT_WEBHOOK_EVENTS,
  type ISessionManager,
  type SessionSummary,
} from '../src/types/contracts.ts';

mock.module('../src/db/client.ts', () => ({
  getSql: () => {
    throw new Error('Database is disabled in unit tests');
  },
  getDb: () => {
    throw new Error('Database is disabled in unit tests');
  },
  checkDbConnection: async () => ({
    connected: false,
    error: 'Database mocked in unit tests',
  }),
  closeDb: async () => {},
}));

const { createApp } = await import('../src/app.ts');

function createAuthMockSessionManager(): ISessionManager {
  const now = new Date().toISOString();
  const sample: SessionSummary = {
    id: 'uuid-auth-test',
    sessionId: 'auth-test',
    label: 'Auth Test',
    tenantId: 'tenant-1',
    phoneNumber: '6281234567890',
    jid: '6281234567890@s.whatsapp.net',
    pushName: 'Tester',
    status: 'CONNECTED',
    authMethod: 'qr',
    webhookUrl: null,
    webhookEvents: [...DEFAULT_WEBHOOK_EVENTS],
    autoReconnect: true,
    metadata: null,
    expiresAt: null,
    hasQr: false,
    lastConnectedAt: now,
    lastDisconnectedAt: null,
    lastError: null,
    createdAt: now,
    updatedAt: now,
  };

  return {
    async restoreSessionsOnBoot() {},
    async shutdownAll() {},
    async createSession() {
      return sample;
    },
    async listSessions() {
      return [sample];
    },
    async getSession() {
      return sample;
    },
    async getQr(sessionId) {
      return { sessionId, status: 'CONNECTED', qr: null, qrDataUrl: null, updatedAt: null };
    },
    async requestPairingCode(sessionId, phoneNumber) {
      return { sessionId, phoneNumber, pairingCode: '12345678' };
    },
    async restartSession() {
      return sample;
    },
    async disconnectSession() {
      return sample;
    },
    async logoutSession() {},
    async deleteSession() {},
    async updateWebhook() {
      return sample;
    },
    async sendText(_sessionId, input) {
      return { messageId: 'm1', toJid: input.to, status: 'sent' };
    },
    async sendMedia(_sessionId, input) {
      return { messageId: 'm2', toJid: input.to, type: input.type, status: 'sent' };
    },
    async sendBulk(_sessionId, input) {
      return { batchId: 'b1', total: input.messages.length, queued: true };
    },
    async listMessages() {
      return { items: [], limit: 50, offset: 0 };
    },
    async checkContacts(_sessionId, phones) {
      return phones.map((p) => ({ input: p, jid: `${p}@s.whatsapp.net`, exists: true }));
    },
    subscribeEvents() {
      return () => {};
    },
    getActiveCount() {
      return 1;
    },
  };
}

describe('Dashboard Login & Session Auth', () => {
  const originalUsername = env.USERNAME;
  const originalPassword = env.PASSWORD;
  const originalTtl = env.SESSION_TTL_SECONDS;
  const testPassword = 'TestPassword@2026';
  let testHash = '';

  const app = createApp({
    sessionManager: createAuthMockSessionManager(),
    skipDbAuth: true,
  });

  beforeEach(async () => {
    if (!testHash) {
      testHash = await Bun.password.hash(testPassword, { algorithm: 'bcrypt', cost: 4 });
    }
    env.USERNAME = 'admin@gmail.com';
    env.PASSWORD = testHash;
    env.SESSION_TTL_SECONDS = 3600;
  });

  afterEach(() => {
    env.USERNAME = originalUsername;
    env.PASSWORD = originalPassword;
    env.SESSION_TTL_SECONDS = originalTtl;
  });

  test('verifyDashboardCredentials validates bcrypt hash and rejects invalid input', async () => {
    const okResult = await verifyDashboardCredentials('ADMIN@gmail.com', testPassword, env);
    expect(okResult).toEqual({ ok: true, username: 'admin@gmail.com' });

    const wrongPass = await verifyDashboardCredentials('admin@gmail.com', 'wrong', env);
    expect(wrongPass).toEqual({ ok: false, reason: 'INVALID_CREDENTIALS' });

    const wrongUser = await verifyDashboardCredentials('other@gmail.com', testPassword, env);
    expect(wrongUser).toEqual({ ok: false, reason: 'INVALID_CREDENTIALS' });
  });

  test('POST /api/v1/auth/login returns 503 when not configured and 500 on malformed hash', async () => {
    env.USERNAME = '';
    env.PASSWORD = '';
    const unconfRes = await app.request('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin@gmail.com', password: testPassword }),
    });
    expect(unconfRes.status).toBe(503);

    env.USERNAME = 'admin@gmail.com';
    env.PASSWORD = 'not-a-bcrypt-hash';
    const badHashRes = await app.request('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin@gmail.com', password: testPassword }),
    });
    expect(badHashRes.status).toBe(500);
  });

  test('POST /api/v1/auth/login validates JSON and credentials', async () => {
    const badJsonRes = await app.request('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{invalid',
    });
    expect(badJsonRes.status).toBe(400);

    const missingFieldsRes = await app.request('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: '', password: '' }),
    });
    expect(missingFieldsRes.status).toBe(400);

    const wrongRes = await app.request('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin@gmail.com', password: 'wrong-password' }),
    });
    expect(wrongRes.status).toBe(401);
  });

  test('login sets HttpOnly cookie, /me validates it, protected endpoints accept cookie and Bearer token, logout clears cookie', async () => {
    const unauthMe = await app.request('/api/v1/auth/me');
    expect(unauthMe.status).toBe(401);

    const loginRes = await app.request('/api/v1/auth/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-Proto': 'https',
      },
      body: JSON.stringify({ username: 'admin@gmail.com', password: testPassword }),
    });
    expect(loginRes.status).toBe(200);

    const setCookieHeader = loginRes.headers.get('set-cookie') ?? '';
    expect(setCookieHeader).toContain(`${DASHBOARD_SESSION_COOKIE}=`);
    expect(setCookieHeader).toContain('HttpOnly');
    expect(setCookieHeader).toContain('SameSite=Lax');
    expect(setCookieHeader).toContain('Secure');

    const loginBody = (await loginRes.json()) as {
      success: boolean;
      data: { token: string; user: { username: string; role: string }; expiresAt: string };
    };
    expect(loginBody.success).toBe(true);
    expect(loginBody.data.user).toEqual({ username: 'admin@gmail.com', role: 'admin' });
    expect(loginBody.data.token.split('.')).toHaveLength(2);

    const cookiePair = setCookieHeader.split(';')[0];

    const meRes = await app.request('/api/v1/auth/me', {
      headers: { Cookie: cookiePair },
    });
    expect(meRes.status).toBe(200);
    const meBody = (await meRes.json()) as {
      success: boolean;
      data: { authenticated: boolean; user: { username: string; role: string } };
    };
    expect(meBody.data.authenticated).toBe(true);
    expect(meBody.data.user.username).toBe('admin@gmail.com');

    // Cookie authorizes protected API endpoints
    const overviewByCookie = await app.request('/api/v1/dashboard/overview', {
      headers: { Cookie: cookiePair },
    });
    expect(overviewByCookie.status).toBe(200);

    // Bearer session token also authorizes protected API endpoints
    const sessionsByBearer = await app.request('/api/v1/sessions', {
      headers: { Authorization: `Bearer ${loginBody.data.token}` },
    });
    expect(sessionsByBearer.status).toBe(200);

    // Tampered token is rejected
    const tamperedToken = `${loginBody.data.token}x`;
    const tamperedRes = await app.request('/api/v1/sessions', {
      headers: { Authorization: `Bearer ${tamperedToken}` },
    });
    expect(tamperedRes.status).toBe(401);

    // Logout clears cookie
    const logoutRes = await app.request('/api/v1/auth/logout', { method: 'POST' });
    expect(logoutRes.status).toBe(200);
    expect(logoutRes.headers.get('set-cookie')).toContain('Max-Age=0');
  });

  test('verifyDashboardSessionToken rejects expired tokens and /login redirects to /dashboard', async () => {
    const expiredEnv = { ...env, SESSION_TTL_SECONDS: -10 };
    const expiredSession = createDashboardSessionToken('admin@gmail.com', expiredEnv);
    expect(verifyDashboardSessionToken(expiredSession.token, env)).toBeNull();

    const redirectRoot = await app.request('/login', { redirect: 'manual' });
    expect(redirectRoot.status).toBe(302);
    expect(redirectRoot.headers.get('location')).toBe('/dashboard');

    const redirectDash = await app.request('/dashboard/login', { redirect: 'manual' });
    expect(redirectDash.status).toBe(302);
    expect(redirectDash.headers.get('location')).toBe('/dashboard');
  });
});
