import { type Context, Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { z } from 'zod';
import type {
  ISessionManager,
  SessionStatus,
  WebhookEventName,
} from '../types/contracts.ts';
import { logger } from '../utils/logger.ts';
import { fail, ok } from '../utils/response.ts';
import { SESSION_EXPIRY_OPTIONS } from '../utils/session-expiry.ts';

const SESSION_STATUSES = [
  'INITIALIZING',
  'QR_READY',
  'PAIRING_CODE_READY',
  'CONNECTING',
  'CONNECTED',
  'DISCONNECTED',
  'LOGGED_OUT',
  'EXPIRED',
] as const satisfies readonly SessionStatus[];

const WEBHOOK_EVENT_NAMES = [
  'session.qr',
  'session.pairing_code',
  'session.connecting',
  'session.connected',
  'session.disconnected',
  'session.logged_out',
  'message.received',
  'message.sent',
  'message.status',
] as const satisfies readonly WebhookEventName[];

const sessionIdSchema = z
  .string()
  .regex(/^[a-zA-Z0-9_-]{3,100}$/, 'sessionId must be 3-100 characters matching [a-zA-Z0-9_-]');

const webhookEventSchema = z.enum(WEBHOOK_EVENT_NAMES);

const nullableWebhookUrlSchema = z
  .union([z.string().trim(), z.null()])
  .transform((val) => {
    if (val === null || val === '') return null;
    return val;
  })
  .refine(
    (val) => {
      if (val === null) return true;
      try {
        const parsed = new URL(val);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
      } catch {
        return false;
      }
    },
    { message: 'webhookUrl must be a valid http(s) URL or null' },
  );

const createSessionSchema = z.object({
  sessionId: sessionIdSchema,
  label: z.string().trim().max(120).optional(),
  tenantId: z.string().trim().max(100).optional(),
  authMethod: z.enum(['qr', 'pairing_code']).default('qr'),
  phoneNumber: z.string().trim().min(6).max(30).optional(),
  webhookUrl: nullableWebhookUrlSchema.optional(),
  webhookSecret: z.string().max(255).nullable().optional(),
  webhookEvents: z.array(webhookEventSchema).optional(),
  autoReconnect: z.boolean().optional(),
  metadata: z.record(z.unknown()).nullable().optional(),
  expiresIn: z.enum(SESSION_EXPIRY_OPTIONS).optional(),
  welcomeMessage: z.string().trim().min(1).max(1000).optional(),
});

const pairSessionSchema = z.object({
  phoneNumber: z.string().trim().min(6, 'phoneNumber is required').max(30),
});

const updateWebhookSchema = z.object({
  webhookUrl: nullableWebhookUrlSchema,
  webhookSecret: z.string().max(255).nullable().optional(),
  webhookEvents: z.array(webhookEventSchema).optional(),
});

const listSessionsQuerySchema = z.object({
  tenantId: z.string().trim().min(1).max(100).optional(),
  status: z.enum(SESSION_STATUSES).optional(),
});

async function parseJsonBody(c: Context): Promise<unknown | undefined> {
  try {
    return await c.req.json();
  } catch {
    return undefined;
  }
}

function handleSessionError(c: Context, err: unknown) {
  const errName = err instanceof Error ? err.name : '';
  const message = err instanceof Error ? err.message : 'Unexpected error';
  const lower = message.toLowerCase();

  if (errName === 'EngineMemoryLimitError' || (err as { statusCode?: number } | null)?.statusCode === 503) {
    return fail(c, 'ENGINE_MEMORY_LIMIT_REACHED', message, 503);
  }
  if (errName === 'SessionExpiredError') {
    return fail(c, 'SESSION_EXPIRED', message, 409);
  }
  if (errName === 'SessionNotFoundError' || lower.includes('not found')) {
    return fail(c, 'SESSION_NOT_FOUND', message, 404);
  }
  if (lower.includes('already exists')) {
    return fail(c, 'SESSION_ALREADY_EXISTS', message, 409);
  }
  if (lower.includes('not connected')) {
    return fail(c, 'SESSION_NOT_CONNECTED', message, 409);
  }
  if (lower.includes('invalid phone') || lower.includes('phone number')) {
    return fail(c, 'INVALID_PHONE_NUMBER', message, 400);
  }

  logger.error({ err }, 'Session route error');
  return fail(c, 'INTERNAL_ERROR', message, 500);
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function decodePngDataUrl(dataUrl: string): Uint8Array<ArrayBuffer> | null {
  const match = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl.trim());
  if (!match?.[1]) return null;
  const buf = Buffer.from(match[1], 'base64');
  const bytes = new Uint8Array(new ArrayBuffer(buf.byteLength));
  bytes.set(buf);
  return bytes;
}

function renderQrHtmlPage(options: {
  sessionId: string;
  status: SessionStatus;
  qrDataUrl: string | null;
  updatedAt: string | null;
}): string {
  const safeId = escapeHtml(options.sessionId);
  const safeStatus = escapeHtml(options.status);
  const safeUpdatedAt = options.updatedAt ? escapeHtml(options.updatedAt) : '—';
  const safeQrSrc =
    options.qrDataUrl && options.qrDataUrl.startsWith('data:image/png;base64,')
      ? escapeHtml(options.qrDataUrl)
      : '';

  const statusColor =
    options.status === 'CONNECTED'
      ? '#16a34a'
      : options.status === 'QR_READY' || options.status === 'PAIRING_CODE_READY'
        ? '#2563eb'
        : options.status === 'LOGGED_OUT' || options.status === 'DISCONNECTED'
          ? '#dc2626'
          : '#d97706';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>WhatsApp QR — ${safeId}</title>
  <style>
    :root { color-scheme: light dark; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 24px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: #0f172a;
      color: #f8fafc;
    }
    .card {
      width: 100%;
      max-width: 440px;
      background: #1e293b;
      border: 1px solid #334155;
      border-radius: 16px;
      padding: 28px;
      text-align: center;
      box-shadow: 0 20px 50px rgba(0, 0, 0, 0.35);
    }
    h1 {
      margin: 0 0 8px;
      font-size: 20px;
      font-weight: 600;
    }
    .session-id {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 13px;
      color: #94a3b8;
      margin-bottom: 16px;
      word-break: break-all;
    }
    .badge {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 6px 14px;
      border-radius: 999px;
      font-size: 12px;
      font-weight: 600;
      letter-spacing: 0.04em;
      background: rgba(255, 255, 255, 0.08);
      border: 1px solid ${statusColor};
      color: #f8fafc;
      margin-bottom: 20px;
    }
    .dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: ${statusColor};
    }
    .qr-box {
      background: #ffffff;
      border-radius: 12px;
      padding: 16px;
      margin: 0 auto 18px;
      width: 280px;
      height: 280px;
      display: flex;
      align-items: center;
      justify-content: center;
      color: #475569;
      font-size: 14px;
    }
    .qr-box img {
      width: 100%;
      height: 100%;
      object-fit: contain;
      display: block;
    }
    .hint {
      font-size: 13px;
      color: #cbd5e1;
      line-height: 1.5;
      margin: 0 0 12px;
    }
    .meta {
      font-size: 12px;
      color: #94a3b8;
    }
    .auth-bar {
      display: none;
      margin-top: 16px;
      padding-top: 14px;
      border-top: 1px solid #334155;
      text-align: left;
    }
    .auth-bar.visible { display: block; }
    .auth-bar label {
      display: block;
      font-size: 12px;
      color: #94a3b8;
      margin-bottom: 6px;
    }
    .auth-row {
      display: flex;
      gap: 8px;
    }
    .auth-row input {
      flex: 1;
      padding: 8px 10px;
      border-radius: 8px;
      border: 1px solid #475569;
      background: #0f172a;
      color: #f8fafc;
      font-size: 13px;
    }
    .auth-row button {
      padding: 8px 12px;
      border-radius: 8px;
      border: none;
      background: #2563eb;
      color: #ffffff;
      font-weight: 600;
      cursor: pointer;
    }
  </style>
</head>
<body>
  <main class="card">
    <h1>WhatsApp Link Device</h1>
    <div class="session-id">${safeId}</div>
    <div class="badge" id="statusBadge">
      <span class="dot" id="statusDot"></span>
      <span id="statusText">${safeStatus}</span>
    </div>
    <div class="qr-box" id="qrBox">
      ${
        safeQrSrc
          ? `<img id="qrImage" src="${safeQrSrc}" alt="WhatsApp QR Code" />`
          : `<span id="qrPlaceholder">${
              options.status === 'CONNECTED'
                ? 'Session is connected!'
                : 'Waiting for QR code...'
            }</span>`
      }
    </div>
    <p class="hint" id="hintText">
      Open WhatsApp &rarr; Linked Devices &rarr; Link a Device and scan the QR code.
    </p>
    <div class="meta">
      Last updated: <span id="updatedAt">${safeUpdatedAt}</span> &bull; Auto-refresh: <span id="refreshState">active</span>
    </div>
    <div class="auth-bar" id="authBar">
      <label for="apiKeyInput">Enter API key to enable live auto-refresh:</label>
      <div class="auth-row">
        <input id="apiKeyInput" type="password" placeholder="X-Api-Key" />
        <button id="saveKeyBtn" type="button">Apply</button>
      </div>
    </div>
  </main>

  <script>
    (function () {
      const POLL_INTERVAL_MS = 2500;
      const STORAGE_KEY = 'wa_api_qr_key';
      const statusText = document.getElementById('statusText');
      const statusBadge = document.getElementById('statusBadge');
      const statusDot = document.getElementById('statusDot');
      const qrBox = document.getElementById('qrBox');
      const updatedAt = document.getElementById('updatedAt');
      const refreshState = document.getElementById('refreshState');
      const hintText = document.getElementById('hintText');
      const authBar = document.getElementById('authBar');
      const apiKeyInput = document.getElementById('apiKeyInput');
      const saveKeyBtn = document.getElementById('saveKeyBtn');

      function colorForStatus(status) {
        if (status === 'CONNECTED') return '#16a34a';
        if (status === 'QR_READY' || status === 'PAIRING_CODE_READY') return '#2563eb';
        if (status === 'LOGGED_OUT' || status === 'DISCONNECTED') return '#dc2626';
        return '#d97706';
      }

      function renderUpdate(data) {
        const status = String(data.status || 'UNKNOWN');
        const color = colorForStatus(status);
        statusText.textContent = status;
        statusBadge.style.borderColor = color;
        statusDot.style.background = color;
        updatedAt.textContent = data.updatedAt || new Date().toLocaleTimeString();

        while (qrBox.firstChild) qrBox.removeChild(qrBox.firstChild);

        if (status === 'CONNECTED') {
          const msg = document.createElement('span');
          msg.textContent = 'Session is connected!';
          qrBox.appendChild(msg);
          hintText.textContent = 'WhatsApp is linked and ready to send and receive messages.';
          refreshState.textContent = 'connected';
          return;
        }

        if (typeof data.qrDataUrl === 'string' && data.qrDataUrl.startsWith('data:image/png;base64,')) {
          const img = document.createElement('img');
          img.src = data.qrDataUrl;
          img.alt = 'WhatsApp QR Code';
          qrBox.appendChild(img);
          hintText.textContent = 'Open WhatsApp -> Linked Devices -> Link a Device and scan the QR code.';
          return;
        }

        const msg = document.createElement('span');
        msg.textContent = 'Waiting for QR code...';
        qrBox.appendChild(msg);
      }

      let apiKey = '';
      try { apiKey = sessionStorage.getItem(STORAGE_KEY) || ''; } catch (_) {}

      saveKeyBtn.addEventListener('click', function () {
        apiKey = apiKeyInput.value.trim();
        try { sessionStorage.setItem(STORAGE_KEY, apiKey); } catch (_) {}
        authBar.classList.remove('visible');
        refreshState.textContent = 'active';
        poll();
      });

      let timer = null;
      async function poll() {
        try {
          const headers = apiKey ? { 'X-Api-Key': apiKey } : {};
          const res = await fetch(window.location.pathname + '?format=json', {
            headers,
            cache: 'no-store',
          });
          if (res.status === 401 || res.status === 403) {
            authBar.classList.add('visible');
            refreshState.textContent = 'awaiting API key';
            return;
          }
          if (!res.ok) {
            refreshState.textContent = 'error (' + res.status + ')';
            return;
          }
          const json = await res.json();
          if (json && json.success && json.data) {
            refreshState.textContent = 'active';
            renderUpdate(json.data);
            if (json.data.status === 'CONNECTED' && timer) {
              clearInterval(timer);
              timer = null;
            }
          }
        } catch (_) {
          refreshState.textContent = 'retrying...';
        }
      }

      timer = setInterval(poll, POLL_INTERVAL_MS);
    })();
  </script>
</body>
</html>`;
}

export function createSessionRoutes(sessionManager: ISessionManager) {
  const app = new Hono();

  app.post('/', async (c) => {
    const body = await parseJsonBody(c);
    if (body === undefined) {
      return fail(c, 'INVALID_JSON', 'Request body must be valid JSON', 400);
    }

    const parsed = createSessionSchema.safeParse(body);
    if (!parsed.success) {
      return fail(c, 'VALIDATION_ERROR', 'Invalid request body', 400, parsed.error.flatten());
    }

    try {
      const session = await sessionManager.createSession(parsed.data);
      return ok(c, session, 201);
    } catch (err) {
      return handleSessionError(c, err);
    }
  });

  app.get('/', async (c) => {
    const rawQuery = {
      tenantId: c.req.query('tenantId') || undefined,
      status: c.req.query('status') || undefined,
    };

    const parsed = listSessionsQuerySchema.safeParse(rawQuery);
    if (!parsed.success) {
      return fail(c, 'VALIDATION_ERROR', 'Invalid query parameters', 400, parsed.error.flatten());
    }

    try {
      const items = await sessionManager.listSessions({
        ...(parsed.data.tenantId ? { tenantId: parsed.data.tenantId } : {}),
        ...(parsed.data.status ? { status: parsed.data.status } : {}),
      });
      return ok(c, { items, count: items.length }, 200);
    } catch (err) {
      return handleSessionError(c, err);
    }
  });

  app.get('/:sessionId', async (c) => {
    const sessionId = c.req.param('sessionId');
    try {
      const session = await sessionManager.getSession(sessionId);
      if (!session) {
        return fail(c, 'SESSION_NOT_FOUND', `Session "${sessionId}" not found`, 404);
      }
      return ok(c, session, 200);
    } catch (err) {
      return handleSessionError(c, err);
    }
  });

  app.get('/:sessionId/qr', async (c) => {
    const sessionId = c.req.param('sessionId');
    const format = (c.req.query('format') || 'json').toLowerCase();

    if (format !== 'json' && format !== 'image' && format !== 'html') {
      return fail(
        c,
        'VALIDATION_ERROR',
        'Invalid format query parameter. Expected json, image, or html.',
        400,
      );
    }

    try {
      const qrResult = await sessionManager.getQr(sessionId);

      if (format === 'json') {
        return ok(c, qrResult, 200);
      }

      if (format === 'image') {
        if (!qrResult.qrDataUrl) {
          return fail(
            c,
            'QR_NOT_AVAILABLE',
            `No QR code is currently available for session "${sessionId}"`,
            404,
          );
        }

        const pngBytes = decodePngDataUrl(qrResult.qrDataUrl);
        if (!pngBytes) {
          return fail(c, 'QR_NOT_AVAILABLE', 'Stored QR code image is invalid', 500);
        }

        return new Response(pngBytes, {
          status: 200,
          headers: {
            'Content-Type': 'image/png',
            'Cache-Control': 'no-store',
          },
        });
      }

      const html = renderQrHtmlPage({
        sessionId: qrResult.sessionId,
        status: qrResult.status,
        qrDataUrl: qrResult.qrDataUrl,
        updatedAt: qrResult.updatedAt,
      });
      return c.html(html, 200, { 'Cache-Control': 'no-store' });
    } catch (err) {
      return handleSessionError(c, err);
    }
  });

  app.post('/:sessionId/pair', async (c) => {
    const sessionId = c.req.param('sessionId');
    const body = await parseJsonBody(c);
    if (body === undefined) {
      return fail(c, 'INVALID_JSON', 'Request body must be valid JSON', 400);
    }

    const parsed = pairSessionSchema.safeParse(body);
    if (!parsed.success) {
      return fail(c, 'VALIDATION_ERROR', 'Invalid request body', 400, parsed.error.flatten());
    }

    try {
      const result = await sessionManager.requestPairingCode(sessionId, parsed.data.phoneNumber);
      return ok(c, result, 200);
    } catch (err) {
      return handleSessionError(c, err);
    }
  });

  app.get('/:sessionId/events', async (c) => {
    const sessionId = c.req.param('sessionId');

    let session;
    try {
      session = await sessionManager.getSession(sessionId);
    } catch (err) {
      return handleSessionError(c, err);
    }

    if (!session) {
      return fail(c, 'SESSION_NOT_FOUND', `Session "${sessionId}" not found`, 404);
    }

    return streamSSE(c, async (stream) => {
      let closed = false;
      let unsubscribe: (() => void) | null = null;
      let pingTimer: ReturnType<typeof setInterval> | null = null;
      let resolveDone: (() => void) | null = null;

      const done = new Promise<void>((resolve) => {
        resolveDone = resolve;
      });

      const cleanup = () => {
        if (closed) return;
        closed = true;
        if (pingTimer) {
          clearInterval(pingTimer);
          pingTimer = null;
        }
        if (unsubscribe) {
          unsubscribe();
          unsubscribe = null;
        }
        resolveDone?.();
      };

      stream.onAbort(cleanup);

      try {
        await stream.writeSSE({
          event: 'status',
          data: JSON.stringify({
            sessionId: session.sessionId,
            status: session.status,
            phoneNumber: session.phoneNumber,
            jid: session.jid,
            pushName: session.pushName,
            hasQr: session.hasQr,
            timestamp: new Date().toISOString(),
          }),
        });

        unsubscribe = sessionManager.subscribeEvents(sessionId, (ev) => {
          if (closed) return;
          void stream
            .writeSSE({
              event: ev.event,
              data: JSON.stringify(ev),
            })
            .catch(() => {
              cleanup();
            });
        });

        pingTimer = setInterval(() => {
          if (closed) return;
          void stream
            .writeSSE({
              event: 'ping',
              data: JSON.stringify({ timestamp: new Date().toISOString() }),
            })
            .catch(() => {
              cleanup();
            });
        }, 15_000);

        await done;
      } catch (err) {
        logger.debug({ err, sessionId }, 'SSE stream closed with error');
        cleanup();
      }
    });
  });

  app.post('/:sessionId/restart', async (c) => {
    const sessionId = c.req.param('sessionId');
    try {
      const session = await sessionManager.restartSession(sessionId);
      return ok(c, session, 200);
    } catch (err) {
      return handleSessionError(c, err);
    }
  });

  app.post('/:sessionId/disconnect', async (c) => {
    const sessionId = c.req.param('sessionId');
    try {
      const session = await sessionManager.disconnectSession(sessionId);
      return ok(c, session, 200);
    } catch (err) {
      return handleSessionError(c, err);
    }
  });

  app.post('/:sessionId/logout', async (c) => {
    const sessionId = c.req.param('sessionId');
    try {
      await sessionManager.logoutSession(sessionId);
      return ok(c, { sessionId, loggedOut: true }, 200);
    } catch (err) {
      return handleSessionError(c, err);
    }
  });

  app.patch('/:sessionId/webhook', async (c) => {
    const sessionId = c.req.param('sessionId');
    const body = await parseJsonBody(c);
    if (body === undefined) {
      return fail(c, 'INVALID_JSON', 'Request body must be valid JSON', 400);
    }

    const parsed = updateWebhookSchema.safeParse(body);
    if (!parsed.success) {
      return fail(c, 'VALIDATION_ERROR', 'Invalid request body', 400, parsed.error.flatten());
    }

    try {
      const session = await sessionManager.updateWebhook(sessionId, parsed.data);
      return ok(c, session, 200);
    } catch (err) {
      return handleSessionError(c, err);
    }
  });

  app.delete('/:sessionId', async (c) => {
    const sessionId = c.req.param('sessionId');
    try {
      await sessionManager.deleteSession(sessionId);
      return ok(c, { sessionId, deleted: true }, 200);
    } catch (err) {
      return handleSessionError(c, err);
    }
  });

  return app;
}
