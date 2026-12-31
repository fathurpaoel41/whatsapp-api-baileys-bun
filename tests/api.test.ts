import { randomUUID } from 'node:crypto';
import { describe, expect, mock, test } from 'bun:test';
import { env } from '../src/config/env.ts';
import {
  DEFAULT_WEBHOOK_EVENTS,
  type CheckContactsInput,
  type ContactCheckResult,
  type CreateSessionInput,
  type ISessionManager,
  type MessageFilterInput,
  type PairingCodeResult,
  type QrResult,
  type SendBulkInput,
  type SendBulkResult,
  type SendMediaInput,
  type SendMediaResult,
  type SendMessageResult,
  type SendTextInput,
  type SessionStatus,
  type SessionStreamEvent,
  type SessionSummary,
  type UpdateWebhookInput,
} from '../src/types/contracts.ts';
import { normalizePhoneNumber, toUserJid } from '../src/utils/jid.ts';

// Ensure GET /health never attempts to connect to a live PostgreSQL server in unit tests.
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
const { EngineMemoryLimitError } = await import('../src/whatsapp/session-manager.ts');

// Minimal valid 1x1 PNG image base64
const SAMPLE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const SAMPLE_QR_DATA_URL = `data:image/png;base64,${SAMPLE_PNG_BASE64}`;

class MockNotFoundError extends Error {
  readonly statusCode = 404;

  constructor(sessionId: string) {
    super(`Session "${sessionId}" not found.`);
    this.name = 'SessionNotFoundError';
  }
}

interface StoredMockSession {
  summary: SessionSummary;
  qr: string | null;
  qrDataUrl: string | null;
  qrUpdatedAt: string | null;
  messages: Array<Record<string, unknown>>;
  listeners: Set<(ev: SessionStreamEvent) => void>;
}

function createMockSessionManager(): ISessionManager {
  const sessions = new Map<string, StoredMockSession>();

  const requireSession = (sessionId: string): StoredMockSession => {
    const entry = sessions.get(sessionId);
    if (!entry) {
      throw new MockNotFoundError(sessionId);
    }
    return entry;
  };

  const manager: ISessionManager = {
    async restoreSessionsOnBoot(): Promise<void> {},
    async shutdownAll(): Promise<void> {},

    async createSession(input: CreateSessionInput): Promise<SessionSummary> {
      if (sessions.has(input.sessionId)) {
        throw new Error(`Session "${input.sessionId}" already exists.`);
      }

      const now = new Date().toISOString();
      const summary: SessionSummary = {
        id: randomUUID(),
        sessionId: input.sessionId,
        label: input.label ?? null,
        tenantId: input.tenantId ?? null,
        phoneNumber: input.phoneNumber ? normalizePhoneNumber(input.phoneNumber) : null,
        jid: null,
        pushName: null,
        status: input.authMethod === 'pairing_code' ? 'PAIRING_CODE_READY' : 'QR_READY',
        authMethod: input.authMethod ?? 'qr',
        webhookUrl: input.webhookUrl ?? null,
        webhookEvents: input.webhookEvents ?? [...DEFAULT_WEBHOOK_EVENTS],
        autoReconnect: input.autoReconnect ?? true,
        metadata: input.metadata ?? null,
        expiresAt: null,
        hasQr: (input.authMethod ?? 'qr') === 'qr',
        lastConnectedAt: null,
        lastDisconnectedAt: null,
        lastError: null,
        createdAt: now,
        updatedAt: now,
      };

      sessions.set(input.sessionId, {
        summary,
        qr: `mock-qr-payload-for-${input.sessionId}`,
        qrDataUrl: SAMPLE_QR_DATA_URL,
        qrUpdatedAt: now,
        messages: [],
        listeners: new Set(),
      });

      return { ...summary };
    },

    async listSessions(filter?: {
      tenantId?: string;
      status?: SessionStatus;
    }): Promise<SessionSummary[]> {
      return [...sessions.values()]
        .map((entry) => entry.summary)
        .filter((s) => {
          if (filter?.tenantId && s.tenantId !== filter.tenantId) return false;
          if (filter?.status && s.status !== filter.status) return false;
          return true;
        })
        .map((s) => ({ ...s }));
    },

    async getSession(sessionId: string): Promise<SessionSummary | null> {
      const entry = sessions.get(sessionId);
      return entry ? { ...entry.summary } : null;
    },

    async getQr(sessionId: string): Promise<QrResult> {
      const entry = requireSession(sessionId);
      return {
        sessionId: entry.summary.sessionId,
        status: entry.summary.status,
        qr: entry.qr,
        qrDataUrl: entry.qrDataUrl,
        updatedAt: entry.qrUpdatedAt,
      };
    },

    async requestPairingCode(
      sessionId: string,
      phoneNumber: string,
    ): Promise<PairingCodeResult> {
      const entry = requireSession(sessionId);
      const normalized = normalizePhoneNumber(phoneNumber);
      entry.summary.phoneNumber = normalized;
      entry.summary.status = 'PAIRING_CODE_READY';
      entry.summary.updatedAt = new Date().toISOString();
      return {
        sessionId,
        phoneNumber: normalized,
        pairingCode: '12345678',
      };
    },

    async restartSession(sessionId: string): Promise<SessionSummary> {
      const entry = requireSession(sessionId);
      entry.summary.status = 'CONNECTED';
      entry.summary.lastConnectedAt = new Date().toISOString();
      entry.summary.updatedAt = entry.summary.lastConnectedAt;
      entry.summary.hasQr = false;
      return { ...entry.summary };
    },

    async disconnectSession(sessionId: string): Promise<SessionSummary> {
      const entry = requireSession(sessionId);
      entry.summary.status = 'DISCONNECTED';
      entry.summary.lastDisconnectedAt = new Date().toISOString();
      entry.summary.updatedAt = entry.summary.lastDisconnectedAt;
      return { ...entry.summary };
    },

    async logoutSession(sessionId: string): Promise<void> {
      const entry = requireSession(sessionId);
      entry.summary.status = 'LOGGED_OUT';
      entry.summary.hasQr = false;
      entry.qr = null;
      entry.qrDataUrl = null;
      entry.summary.updatedAt = new Date().toISOString();
    },

    async deleteSession(sessionId: string): Promise<void> {
      requireSession(sessionId);
      sessions.delete(sessionId);
    },

    async updateWebhook(
      sessionId: string,
      input: UpdateWebhookInput,
    ): Promise<SessionSummary> {
      const entry = requireSession(sessionId);
      entry.summary.webhookUrl = input.webhookUrl;
      if (input.webhookEvents) {
        entry.summary.webhookEvents = [...input.webhookEvents];
      }
      entry.summary.updatedAt = new Date().toISOString();
      return { ...entry.summary };
    },

    async sendText(sessionId: string, input: SendTextInput): Promise<SendMessageResult> {
      const entry = requireSession(sessionId);
      const toJid = toUserJid(input.to);
      const messageId = `MSG-${randomUUID().slice(0, 8)}`;
      const isAsync = input.async !== false;
      entry.messages.push({
        id: messageId,
        direction: 'outbound',
        type: 'text',
        toJid,
        text: input.text,
        externalRef: input.externalRef ?? null,
      });
      return {
        messageId,
        toJid,
        status: isAsync ? 'QUEUED' : 'SENT',
        queued: isAsync,
        ...(input.externalRef ? { externalRef: input.externalRef } : {}),
      };
    },

    async sendMedia(
      sessionId: string,
      input: SendMediaInput,
    ): Promise<SendMediaResult> {
      const entry = requireSession(sessionId);
      const toJid = toUserJid(input.to);
      const messageId = `MEDIA-${randomUUID().slice(0, 8)}`;
      const isAsync = input.async !== false;
      entry.messages.push({
        id: messageId,
        direction: 'outbound',
        type: input.type,
        toJid,
        caption: input.caption ?? null,
        externalRef: input.externalRef ?? null,
      });
      return {
        messageId,
        toJid,
        type: input.type,
        status: isAsync ? 'QUEUED' : 'SENT',
        queued: isAsync,
        ...(input.externalRef ? { externalRef: input.externalRef } : {}),
      };
    },

    async sendBulk(sessionId: string, input: SendBulkInput): Promise<SendBulkResult> {
      requireSession(sessionId);
      return {
        batchId: `BATCH-${randomUUID().slice(0, 8)}`,
        total: input.messages.length,
        queued: true,
      };
    },

    async listMessages(
      sessionId: string,
      filter?: MessageFilterInput,
    ): Promise<{ items: unknown[]; limit: number; offset: number }> {
      const entry = requireSession(sessionId);
      const limit = filter?.limit ?? 50;
      const offset = filter?.offset ?? 0;
      const filtered = entry.messages.filter((m) => {
        if (filter?.direction && m.direction !== filter.direction) return false;
        if (filter?.externalRef && m.externalRef !== filter.externalRef) return false;
        return true;
      });
      return {
        items: filtered.slice(offset, offset + limit),
        limit,
        offset,
      };
    },

    async checkContacts(
      sessionId: string,
      phones: CheckContactsInput['phones'],
    ): Promise<ContactCheckResult[]> {
      requireSession(sessionId);
      return phones.map((phone) => {
        const jid = toUserJid(phone);
        return {
          input: phone,
          jid,
          exists: !jid.startsWith('628000'),
        };
      });
    },

    subscribeEvents(
      sessionId: string,
      listener: (ev: SessionStreamEvent) => void,
    ): () => void {
      const entry = requireSession(sessionId);
      entry.listeners.add(listener);
      return () => {
        entry.listeners.delete(listener);
      };
    },

    getActiveCount(): number {
      return [...sessions.values()].filter(
        (entry) => entry.summary.status === 'CONNECTED',
      ).length;
    },
  };

  return manager;
}

describe('WhatsApp HTTP API', () => {
  const mockSessionManager = createMockSessionManager();
  const app = createApp({
    sessionManager: mockSessionManager,
    skipDbAuth: true,
  });

  const apiKeyHeaders = (extra?: Record<string, string>) => ({
    'X-Api-Key': env.MASTER_API_KEY,
    ...extra,
  });

  const jsonHeaders = () =>
    apiKeyHeaders({ 'Content-Type': 'application/json' });

  test('GET /favicon.ico returns 204', async () => {
    const res = await app.request('/favicon.ico');
    expect(res.status).toBe(204);
  });

  test('GET /health returns 200 JSON with success, runtime, and activeSessions', async () => {
    const res = await app.request('/health');
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      success: boolean;
      data: { runtime: string; activeSessions: number; status: string };
    };
    expect(body.success).toBe(true);
    expect(body.data.runtime).toBe('bun');
    expect(typeof body.data.activeSessions).toBe('number');
    expect(body.data.activeSessions).toBe(0);
  });

  test('GET /openapi.json returns valid OpenAPI 3.1.0 spec', async () => {
    const res = await app.request('/openapi.json');
    expect(res.status).toBe(200);
    const spec = (await res.json()) as {
      openapi: string;
      info?: { title?: string };
      paths?: Record<string, unknown>;
    };
    expect(spec.openapi).toBe('3.1.0');
    expect(spec.info?.title).toBeDefined();
    expect(spec.paths).toBeDefined();
    expect(Object.keys(spec.paths ?? {}).length).toBeGreaterThan(0);
  });

  test('GET /docs returns Swagger UI HTML and GET /swagger redirects to /docs', async () => {
    const res = await app.request('/docs');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    const html = await res.text();
    expect(html).toContain('swagger-ui');
    expect(html).toContain('/openapi.json');
    expect(html).toContain('persistAuthorization');

    const redirectRes = await app.request('/swagger', { redirect: 'manual' });
    expect(redirectRes.status).toBe(302);
    expect(redirectRes.headers.get('location')).toBe('/docs');
  });

  test('GET /api/v1/sessions enforces API key auth (X-Api-Key and Bearer)', async () => {
    const noKeyRes = await app.request('/api/v1/sessions');
    expect(noKeyRes.status).toBe(401);

    const wrongKeyRes = await app.request('/api/v1/sessions', {
      headers: { 'X-Api-Key': 'definitely-wrong-key' },
    });
    expect(wrongKeyRes.status).toBe(401);

    const xApiKeyRes = await app.request('/api/v1/sessions', {
      headers: apiKeyHeaders(),
    });
    expect(xApiKeyRes.status).toBe(200);
    const xApiKeyBody = (await xApiKeyRes.json()) as {
      success: boolean;
      data: { items: SessionSummary[]; count: number };
    };
    expect(xApiKeyBody.success).toBe(true);
    expect(xApiKeyBody.data.items).toEqual([]);
    expect(xApiKeyBody.data.count).toBe(0);

    const bearerRes = await app.request('/api/v1/sessions', {
      headers: { Authorization: `Bearer ${env.MASTER_API_KEY}` },
    });
    expect(bearerRes.status).toBe(200);
  });

  test('dynamic multi-session creation, tenant filtering, and 404 lookup', async () => {
    const payloads = [
      { sessionId: 'user-1', tenantId: 'tenant-a', label: 'User One' },
      { sessionId: 'user-2', tenantId: 'tenant-a', label: 'User Two' },
      { sessionId: 'user-3', tenantId: 'tenant-b', label: 'User Three' },
    ];

    for (const payload of payloads) {
      const res = await app.request('/api/v1/sessions', {
        method: 'POST',
        headers: jsonHeaders(),
        body: JSON.stringify(payload),
      });
      expect(res.status).toBe(201);
      const body = (await res.json()) as { success: boolean; data: SessionSummary };
      expect(body.success).toBe(true);
      expect(body.data.sessionId).toBe(payload.sessionId);
      expect(body.data.tenantId).toBe(payload.tenantId);
    }

    const allRes = await app.request('/api/v1/sessions', {
      headers: apiKeyHeaders(),
    });
    expect(allRes.status).toBe(200);
    const allBody = (await allRes.json()) as {
      success: boolean;
      data: { items: SessionSummary[]; count: number };
    };
    expect(allBody.data.count).toBe(3);

    const filteredRes = await app.request('/api/v1/sessions?tenantId=tenant-a', {
      headers: apiKeyHeaders(),
    });
    expect(filteredRes.status).toBe(200);
    const filteredBody = (await filteredRes.json()) as {
      success: boolean;
      data: { items: SessionSummary[]; count: number };
    };
    expect(filteredBody.data.count).toBe(2);
    expect(filteredBody.data.items.map((s) => s.sessionId).sort()).toEqual([
      'user-1',
      'user-2',
    ]);

    const missingRes = await app.request('/api/v1/sessions/nonexistent', {
      headers: apiKeyHeaders(),
    });
    expect(missingRes.status).toBe(404);
    const missingBody = (await missingRes.json()) as {
      success: boolean;
      error: { code: string };
    };
    expect(missingBody.success).toBe(false);
    expect(missingBody.error.code).toBe('SESSION_NOT_FOUND');
  });

  test('GET /api/v1/sessions/user-1/qr supports json, image, and html formats', async () => {
    const jsonRes = await app.request('/api/v1/sessions/user-1/qr?format=json', {
      headers: apiKeyHeaders(),
    });
    expect(jsonRes.status).toBe(200);
    const qrJson = (await jsonRes.json()) as { success: boolean; data: QrResult };
    expect(qrJson.success).toBe(true);
    expect(qrJson.data.sessionId).toBe('user-1');
    expect(qrJson.data.qr).toContain('user-1');
    expect(qrJson.data.qrDataUrl).toBe(SAMPLE_QR_DATA_URL);

    const imgRes = await app.request('/api/v1/sessions/user-1/qr?format=image', {
      headers: apiKeyHeaders(),
    });
    expect(imgRes.status).toBe(200);
    expect(imgRes.headers.get('content-type')).toBe('image/png');
    const bytes = new Uint8Array(await imgRes.arrayBuffer());
    expect(bytes.byteLength).toBeGreaterThan(8);
    // PNG magic signature: 89 50 4E 47
    expect(Array.from(bytes.slice(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);

    const htmlRes = await app.request('/api/v1/sessions/user-1/qr?format=html', {
      headers: apiKeyHeaders(),
    });
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers.get('content-type')).toContain('text/html');
    const html = await htmlRes.text();
    expect(html).toContain('user-1');
    expect(html).toContain('data:image/png;base64,');
    expect(html).toContain('<img id="qrImage"');
  });

  test('GET /api/v1/sessions/:id/qr?format=html escapes sessionId against XSS', async () => {
    const xssId = '<script>alert(1)</script>';
    const encodedId = encodeURIComponent(xssId);
    await mockSessionManager.createSession({ sessionId: xssId });

    const res = await app.request(`/api/v1/sessions/${encodedId}/qr?format=html`, {
      headers: apiKeyHeaders(),
    });
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');

    await mockSessionManager.deleteSession(xssId);
  });

  test('POST /api/v1/sessions/user-1/pair returns 8-digit pairing code', async () => {
    const res = await app.request('/api/v1/sessions/user-1/pair', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({ phoneNumber: '0812-3456-7890' }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { success: boolean; data: PairingCodeResult };
    expect(body.success).toBe(true);
    expect(body.data.sessionId).toBe('user-1');
    expect(body.data.phoneNumber).toBe('6281234567890');
    expect(body.data.pairingCode).toMatch(/^\d{8}$/);
  });

  test('message endpoints: text (202 async & 201 sync), media (202 async, 201 sync & 400 validation), bulk (202), list (200)', async () => {
    const textAsyncRes = await app.request('/api/v1/sessions/user-1/messages/text', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({
        to: '0812-3456-7890',
        text: 'Hello from Bun test (async)!',
        externalRef: 'inv-1001',
      }),
    });
    expect(textAsyncRes.status).toBe(202);
    const textAsyncBody = (await textAsyncRes.json()) as {
      success: boolean;
      data: SendMessageResult;
    };
    expect(textAsyncBody.success).toBe(true);
    expect(textAsyncBody.data.toJid).toBe('6281234567890@s.whatsapp.net');
    expect(textAsyncBody.data.status).toBe('QUEUED');
    expect(textAsyncBody.data.queued).toBe(true);
    expect(textAsyncBody.data.externalRef).toBe('inv-1001');

    const textSyncRes = await app.request('/api/v1/sessions/user-1/messages/text', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({
        to: '0812-3456-7890',
        text: 'Hello from Bun test (sync)!',
        externalRef: 'inv-1002',
        async: false,
      }),
    });
    expect(textSyncRes.status).toBe(201);
    const textSyncBody = (await textSyncRes.json()) as {
      success: boolean;
      data: SendMessageResult;
    };
    expect(textSyncBody.success).toBe(true);
    expect(textSyncBody.data.toJid).toBe('6281234567890@s.whatsapp.net');
    expect(textSyncBody.data.status).toBe('SENT');
    expect(textSyncBody.data.queued).toBe(false);
    expect(textSyncBody.data.externalRef).toBe('inv-1002');

    const badMediaRes = await app.request('/api/v1/sessions/user-1/messages/media', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({
        to: '0812-3456-7890',
        type: 'image',
        caption: 'Missing media source',
      }),
    });
    expect(badMediaRes.status).toBe(400);
    const badMediaBody = (await badMediaRes.json()) as {
      success: boolean;
      error: { code: string };
    };
    expect(badMediaBody.success).toBe(false);
    expect(badMediaBody.error.code).toBe('VALIDATION_ERROR');

    const mediaAsyncRes = await app.request('/api/v1/sessions/user-1/messages/media', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({
        to: '0812-3456-7890',
        type: 'image',
        mediaBase64: SAMPLE_PNG_BASE64,
        mimeType: 'image/png',
        caption: 'Invoice preview (async)',
      }),
    });
    expect(mediaAsyncRes.status).toBe(202);
    const mediaAsyncBody = (await mediaAsyncRes.json()) as {
      success: boolean;
      data: SendMediaResult;
    };
    expect(mediaAsyncBody.success).toBe(true);
    expect(mediaAsyncBody.data.type).toBe('image');
    expect(mediaAsyncBody.data.status).toBe('QUEUED');
    expect(mediaAsyncBody.data.queued).toBe(true);

    const mediaSyncRes = await app.request('/api/v1/sessions/user-1/messages/media', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({
        to: '0812-3456-7890',
        type: 'image',
        mediaBase64: SAMPLE_PNG_BASE64,
        mimeType: 'image/png',
        caption: 'Invoice preview (sync)',
        async: false,
      }),
    });
    expect(mediaSyncRes.status).toBe(201);
    const mediaSyncBody = (await mediaSyncRes.json()) as {
      success: boolean;
      data: SendMediaResult;
    };
    expect(mediaSyncBody.success).toBe(true);
    expect(mediaSyncBody.data.type).toBe('image');
    expect(mediaSyncBody.data.status).toBe('SENT');
    expect(mediaSyncBody.data.queued).toBe(false);

    const bulkRes = await app.request('/api/v1/sessions/user-1/messages/bulk', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({
        messages: [
          { to: '0812-1111-2222', text: 'Bulk 1' },
          { to: '0812-3333-4444', text: 'Bulk 2' },
        ],
        minDelayMs: 1000,
        maxDelayMs: 2000,
      }),
    });
    expect(bulkRes.status).toBe(202);
    const bulkBody = (await bulkRes.json()) as {
      success: boolean;
      data: SendBulkResult;
    };
    expect(bulkBody.success).toBe(true);
    expect(typeof bulkBody.data.batchId).toBe('string');
    expect(bulkBody.data.batchId.length).toBeGreaterThan(0);
    expect(bulkBody.data.total).toBe(2);
    expect(bulkBody.data.queued).toBe(true);

    const listRes = await app.request(
      '/api/v1/sessions/user-1/messages?direction=outbound&externalRef=inv-1001',
      { headers: apiKeyHeaders() },
    );
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as {
      success: boolean;
      data: { items: unknown[]; limit: number; offset: number };
    };
    expect(listBody.success).toBe(true);
    expect(listBody.data.items).toHaveLength(1);
  });

  test('POST /api/v1/sessions/user-1/contacts/check returns 200 with check results', async () => {
    const res = await app.request('/api/v1/sessions/user-1/contacts/check', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({
        phones: ['0812-3456-7890', '0800-0111-2222'],
      }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      success: boolean;
      data: { items: ContactCheckResult[]; count: number };
    };
    expect(body.success).toBe(true);
    expect(body.data.count).toBe(2);
    expect(body.data.items[0]).toEqual({
      input: '0812-3456-7890',
      jid: '6281234567890@s.whatsapp.net',
      exists: true,
    });
    expect(body.data.items[1]).toEqual({
      input: '0800-0111-2222',
      jid: '6280001112222@s.whatsapp.net',
      exists: false,
    });
  });

  test('lifecycle endpoints: webhook, restart, disconnect, logout, delete', async () => {
    const webhookRes = await app.request('/api/v1/sessions/user-1/webhook', {
      method: 'PATCH',
      headers: jsonHeaders(),
      body: JSON.stringify({
        webhookUrl: 'https://example.com/hooks/whatsapp',
        webhookSecret: 'whsec_123',
        webhookEvents: ['message.received', 'session.connected'],
      }),
    });
    expect(webhookRes.status).toBe(200);
    const webhookBody = (await webhookRes.json()) as {
      success: boolean;
      data: SessionSummary;
    };
    expect(webhookBody.data.webhookUrl).toBe('https://example.com/hooks/whatsapp');
    expect(webhookBody.data.webhookEvents).toEqual([
      'message.received',
      'session.connected',
    ]);

    const restartRes = await app.request('/api/v1/sessions/user-1/restart', {
      method: 'POST',
      headers: apiKeyHeaders(),
    });
    expect(restartRes.status).toBe(200);
    const restartBody = (await restartRes.json()) as {
      success: boolean;
      data: SessionSummary;
    };
    expect(restartBody.data.status).toBe('CONNECTED');
    expect(mockSessionManager.getActiveCount()).toBe(1);

    const disconnectRes = await app.request('/api/v1/sessions/user-1/disconnect', {
      method: 'POST',
      headers: apiKeyHeaders(),
    });
    expect(disconnectRes.status).toBe(200);
    const disconnectBody = (await disconnectRes.json()) as {
      success: boolean;
      data: SessionSummary;
    };
    expect(disconnectBody.data.status).toBe('DISCONNECTED');
    expect(mockSessionManager.getActiveCount()).toBe(0);

    const logoutRes = await app.request('/api/v1/sessions/user-1/logout', {
      method: 'POST',
      headers: apiKeyHeaders(),
    });
    expect(logoutRes.status).toBe(200);
    const logoutBody = (await logoutRes.json()) as {
      success: boolean;
      data: { sessionId: string; loggedOut: boolean };
    };
    expect(logoutBody.data).toEqual({ sessionId: 'user-1', loggedOut: true });

    const deleteRes = await app.request('/api/v1/sessions/user-3', {
      method: 'DELETE',
      headers: apiKeyHeaders(),
    });
    expect(deleteRes.status).toBe(200);
    const deleteBody = (await deleteRes.json()) as {
      success: boolean;
      data: { sessionId: string; deleted: boolean };
    };
    expect(deleteBody.data).toEqual({ sessionId: 'user-3', deleted: true });

    const deletedLookup = await app.request('/api/v1/sessions/user-3', {
      headers: apiKeyHeaders(),
    });
    expect(deletedLookup.status).toBe(404);
  });

  test('POST /api/v1/sessions returns 503 ENGINE_MEMORY_LIMIT_REACHED on EngineMemoryLimitError', async () => {
    const limitedManager = createMockSessionManager();
    limitedManager.createSession = async () => {
      throw new EngineMemoryLimitError(495.2, 500);
    };

    const limitedApp = createApp({
      sessionManager: limitedManager,
      skipDbAuth: true,
    });

    const res = await limitedApp.request('/api/v1/sessions', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({ sessionId: 'oom-session' }),
    });
    expect(res.status).toBe(503);
    const body = (await res.json()) as {
      success: boolean;
      error: { code: string; message: string };
    };
    expect(body.success).toBe(false);
    expect(body.error.code).toBe('ENGINE_MEMORY_LIMIT_REACHED');
  });
});
