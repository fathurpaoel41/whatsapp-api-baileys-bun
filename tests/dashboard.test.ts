import { describe, expect, mock, test } from 'bun:test';
import { env } from '../src/config/env.ts';
import type {
  DashboardOverview,
  DashboardTraffic,
} from '../src/routes/dashboard.routes.ts';
import {
  DEFAULT_WEBHOOK_EVENTS,
  type ISessionManager,
  type SessionStatus,
  type SessionSummary,
} from '../src/types/contracts.ts';

// Ensure dashboard routes never attempt to connect to a live PostgreSQL server in unit tests.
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

function makeSession(sessionId: string, status: SessionStatus): SessionSummary {
  const now = new Date().toISOString();
  return {
    id: `uuid-${sessionId}`,
    sessionId,
    label: `Label ${sessionId}`,
    tenantId: 'tenant-1',
    phoneNumber: status === 'CONNECTED' ? '6281234567890' : null,
    jid: status === 'CONNECTED' ? '6281234567890@s.whatsapp.net' : null,
    pushName: status === 'CONNECTED' ? `Push ${sessionId}` : null,
    status,
    authMethod: 'qr',
    webhookUrl: null,
    webhookEvents: [...DEFAULT_WEBHOOK_EVENTS],
    autoReconnect: true,
    metadata: null,
    expiresAt: null,
    hasQr: status === 'QR_READY',
    lastConnectedAt: status === 'CONNECTED' ? now : null,
    lastDisconnectedAt: null,
    lastError: null,
    createdAt: now,
    updatedAt: now,
  };
}

function createDashboardMockSessionManager(): ISessionManager {
  const sessions: SessionSummary[] = [
    makeSession('s1', 'CONNECTED'),
    makeSession('s2', 'CONNECTED'),
    makeSession('s3', 'QR_READY'),
  ];

  return {
    async restoreSessionsOnBoot() {},
    async shutdownAll() {},
    async createSession(input) {
      return makeSession(input.sessionId, 'QR_READY');
    },
    async listSessions(filter) {
      return sessions.filter((s) => {
        if (filter?.tenantId && s.tenantId !== filter.tenantId) return false;
        if (filter?.status && s.status !== filter.status) return false;
        return true;
      });
    },
    async getSession(sessionId) {
      return sessions.find((s) => s.sessionId === sessionId) ?? null;
    },
    async getQr(sessionId) {
      return {
        sessionId,
        status: 'QR_READY',
        qr: null,
        qrDataUrl: null,
        updatedAt: null,
      };
    },
    async requestPairingCode(sessionId, phoneNumber) {
      return { sessionId, phoneNumber, pairingCode: '12345678' };
    },
    async restartSession(sessionId) {
      return makeSession(sessionId, 'CONNECTED');
    },
    async disconnectSession(sessionId) {
      return makeSession(sessionId, 'DISCONNECTED');
    },
    async logoutSession() {},
    async deleteSession() {},
    async updateWebhook(sessionId) {
      return makeSession(sessionId, 'CONNECTED');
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
      return 2;
    },
  };
}

describe('Dashboard UI & API', () => {
  const app = createApp({
    sessionManager: createDashboardMockSessionManager(),
    skipDbAuth: true,
  });

  const apiKeyHeaders = {
    'X-Api-Key': env.MASTER_API_KEY,
  };

  test('GET / returns 302 redirecting to /dashboard', async () => {
    const res = await app.request('/', { redirect: 'manual' });
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('/dashboard');
  });

  test('GET /dashboard returns 200 HTML with expected sections and no import features', async () => {
    const res = await app.request('/dashboard');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');

    const html = await res.text();
    expect(html).toContain('API Keys');
    expect(html).toContain('Tambah Sesi');
    expect(html.includes('Grafik') || html.includes('Trafik')).toBe(true);
    expect(html).toContain('RAM');
    expect(html).toContain('Penggunaan RAM per Sesi');
    expect(html).toContain('RAM Sesi');
    expect(html).toContain('Optimalkan RAM');
    expect(html).toContain('Compact --smol');
    expect(html).toContain('Swagger Docs');

    const lower = html.toLowerCase();
    expect(lower).not.toContain('import kontak');
    expect(lower).not.toContain('import pesan');
  });

  test('GET /dashboard/styles.css returns 200 text/css', async () => {
    const res = await app.request('/dashboard/styles.css');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/css');
    const css = await res.text();
    expect(css.length).toBeGreaterThan(0);
  });

  test('GET /dashboard/app.js returns 200 javascript', async () => {
    const res = await app.request('/dashboard/app.js');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('javascript');
    const js = await res.text();
    expect(js.length).toBeGreaterThan(0);
  });

  test('GET /api/v1/dashboard/overview enforces auth and returns session & memory stats', async () => {
    const unauthRes = await app.request('/api/v1/dashboard/overview');
    expect(unauthRes.status).toBe(401);

    const res = await app.request('/api/v1/dashboard/overview', {
      headers: apiKeyHeaders,
    });
    expect(res.status).toBe(200);

    const body = (await res.json()) as {
      success: boolean;
      data: DashboardOverview;
    };
    expect(body.success).toBe(true);
    expect(body.data.sessions.total).toBe(3);
    expect(body.data.sessions.connected).toBe(2);
    expect(body.data.sessions.qrReady).toBe(1);
    expect(body.data.sessions.activeSockets).toBe(2);
    expect(body.data.system.processMemory.rssMb).toBeGreaterThan(0);
    expect(body.data.system.processMemory.heapUsedMb).toBeGreaterThan(0);
    expect(body.data.system.processMemory.maxEngineRamMb).toBe(500);
    expect(body.data.system.processMemory.engineBudgetPercent).toBeGreaterThanOrEqual(0);
    expect(body.data.system.processMemory.engineHeadroomMb).toBeGreaterThanOrEqual(0);
    expect(body.data.system.processMemory.lowMemoryMode).toBe(true);
    expect(body.data.system.hostMemory.totalMb).toBeGreaterThan(0);
    expect(body.data.system.ramHistory.length).toBeGreaterThanOrEqual(1);
    expect(typeof body.data.sessionMemory.processRssMb).toBe('number');
    expect(typeof body.data.sessionMemory.serverBaselineMb).toBe('number');
    expect(typeof body.data.sessionMemory.sessionsTotalMb).toBe('number');
    expect(typeof body.data.sessionMemory.avgActiveSessionMb).toBe('number');
    expect(body.data.sessionMemory.items).toHaveLength(3);
  });

  test('GET /api/v1/dashboard/traffic supports 24h, 7d, and rejects invalid range', async () => {
    const res24h = await app.request('/api/v1/dashboard/traffic?range=24h', {
      headers: apiKeyHeaders,
    });
    expect(res24h.status).toBe(200);
    const body24h = (await res24h.json()) as {
      success: boolean;
      data: DashboardTraffic;
    };
    expect(body24h.success).toBe(true);
    expect(body24h.data.range).toBe('24h');
    expect(body24h.data.buckets).toHaveLength(24);
    expect(body24h.data.perSessionTotals).toHaveLength(3);

    const res7d = await app.request('/api/v1/dashboard/traffic?range=7d', {
      headers: apiKeyHeaders,
    });
    expect(res7d.status).toBe(200);
    const body7d = (await res7d.json()) as {
      success: boolean;
      data: DashboardTraffic;
    };
    expect(body7d.success).toBe(true);
    expect(body7d.data.range).toBe('7d');
    expect(body7d.data.buckets).toHaveLength(7);

    const invalidRes = await app.request('/api/v1/dashboard/traffic?range=invalid', {
      headers: apiKeyHeaders,
    });
    expect(invalidRes.status).toBe(400);
  });

  test('POST /api/v1/dashboard/gc enforces auth and returns compact GC stats', async () => {
    const unauthRes = await app.request('/api/v1/dashboard/gc', {
      method: 'POST',
    });
    expect(unauthRes.status).toBe(401);

    const res = await app.request('/api/v1/dashboard/gc', {
      method: 'POST',
      headers: apiKeyHeaders,
    });
    expect(res.status).toBe(200);

    const body = (await res.json()) as {
      success: boolean;
      data: {
        beforeRssMb: number;
        afterRssMb: number;
        freedMb: number;
        flushedCaches: number;
        maxEngineRamMb: number;
      };
    };
    expect(body.success).toBe(true);
    expect(typeof body.data.beforeRssMb).toBe('number');
    expect(typeof body.data.afterRssMb).toBe('number');
    expect(typeof body.data.freedMb).toBe('number');
    expect(typeof body.data.flushedCaches).toBe('number');
    expect(body.data.maxEngineRamMb).toBe(500);
  });
});
