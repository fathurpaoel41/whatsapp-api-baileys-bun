import { randomUUID } from 'node:crypto';
import type { Boom } from '@hapi/boom';
import makeWASocket, {
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
  proto,
  type AnyMediaMessageContent,
  type WAMessage,
  type WASocket,
  type WAVersion,
} from 'baileys';
import { and, desc, eq, isNotNull, ne, type SQL } from 'drizzle-orm';
import QRCode from 'qrcode';
import { env } from '../config/env.ts';
import { getDb } from '../db/client.ts';
import { waMessages, waSessions } from '../db/schema.ts';
import {
  DEFAULT_WEBHOOK_EVENTS,
  type AuthMethod,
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
  type WebhookEventName,
} from '../types/contracts.ts';
import {
  extractPhoneFromJid,
  normalizePhoneNumber,
  toUserJid,
} from '../utils/jid.ts';
import { createChildLogger } from '../utils/logger.ts';
import { sessionEventBus } from './event-bus.ts';
import {
  deserializeBaileysData,
  serializeBaileysData,
  usePostgresAuthState,
} from './postgres-auth-state.ts';
import { webhookDispatcher } from './webhook-dispatcher.ts';

const managerLogger = createChildLogger({ module: 'session-manager' });
const baileysLogger = createChildLogger({ module: 'baileys' });
baileysLogger.level = env.NODE_ENV === 'test' ? 'silent' : 'warn';

const FALLBACK_WA_VERSION: WAVersion = [2, 3000, 1019707846];
const VERSION_CACHE_TTL_MS = 60 * 60 * 1000;
const BOOT_RESTORE_STAGGER_MS = 300;
const RESTART_REQUIRED_DELAY_MS = 500;
const MAX_RECONNECT_ATTEMPTS = 10;
const MAX_RECONNECT_DELAY_MS = 30_000;
const DEFAULT_BULK_MIN_DELAY_MS = 3000;
const DEFAULT_BULK_MAX_DELAY_MS = 8000;

export class SessionNotFoundError extends Error {
  readonly statusCode = 404;

  constructor(sessionId: string) {
    super(`Session "${sessionId}" not found.`);
    this.name = 'SessionNotFoundError';
  }
}

export class SessionNotConnectedError extends Error {
  readonly statusCode = 409;

  constructor(sessionId: string, status?: string) {
    super(
      status
        ? `Session "${sessionId}" is not connected (current status: ${status}).`
        : `Session "${sessionId}" is not connected.`,
    );
    this.name = 'SessionNotConnectedError';
  }
}

type SessionRow = typeof waSessions.$inferSelect;

interface RuntimeSession {
  socket: WASocket | null;
  qr: string | null;
  qrDataUrl: string | null;
  qrUpdatedAt: Date | null;
  status: SessionStatus;
  reconnectAttempts: number;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
  isStopping: boolean;
  pairingCode: string | null;
  generation: number;
}

interface ExtractedMessage {
  messageType: string;
  textContent: string | null;
  mediaMeta: Record<string, unknown> | null;
}

const BAILEYS_STATUS_MAP: Record<number, string> = {
  0: 'ERROR',
  1: 'PENDING',
  2: 'SERVER_ACK',
  3: 'DELIVERY_ACK',
  4: 'READ',
  5: 'PLAYED',
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function randomIntBetween(min: number, max: number): number {
  const safeMin = Math.max(0, Math.floor(min));
  const safeMax = Math.max(safeMin, Math.floor(max));
  return safeMin + Math.floor(Math.random() * (safeMax - safeMin + 1));
}

function parseBase64Payload(input: string): Buffer {
  const trimmed = input.trim();
  const commaIdx = trimmed.indexOf(',');
  const payload =
    trimmed.startsWith('data:') && commaIdx !== -1
      ? trimmed.slice(commaIdx + 1)
      : trimmed;
  return Buffer.from(payload, 'base64');
}

function toTimestampDate(rawTs: unknown): Date | null {
  if (rawTs === null || rawTs === undefined) return null;
  if (typeof rawTs === 'number' && Number.isFinite(rawTs)) {
    return new Date(rawTs > 1e12 ? rawTs : rawTs * 1000);
  }
  if (typeof rawTs === 'string') {
    const num = Number(rawTs);
    if (Number.isFinite(num)) {
      return new Date(num > 1e12 ? num : num * 1000);
    }
  }
  if (typeof rawTs === 'object' && 'toNumber' in rawTs) {
    const fn = (rawTs as { toNumber?: () => number }).toNumber;
    if (typeof fn === 'function') {
      const num = fn.call(rawTs);
      if (Number.isFinite(num)) {
        return new Date(num > 1e12 ? num : num * 1000);
      }
    }
  }
  return null;
}

function unwrapMessageContent(
  message: proto.IMessage | null | undefined,
): proto.IMessage | null {
  let current = message ?? null;
  for (let i = 0; i < 5 && current; i++) {
    if (current.ephemeralMessage?.message) {
      current = current.ephemeralMessage.message;
    } else if (current.viewOnceMessage?.message) {
      current = current.viewOnceMessage.message;
    } else if (current.viewOnceMessageV2?.message) {
      current = current.viewOnceMessageV2.message;
    } else if (current.viewOnceMessageV2Extension?.message) {
      current = current.viewOnceMessageV2Extension.message;
    } else if (current.documentWithCaptionMessage?.message) {
      current = current.documentWithCaptionMessage.message;
    } else {
      break;
    }
  }
  return current;
}

function extractMessageDetails(
  rawMessage: proto.IMessage | null | undefined,
): ExtractedMessage {
  const msg = unwrapMessageContent(rawMessage);
  if (!msg) {
    return { messageType: 'unknown', textContent: null, mediaMeta: null };
  }

  if (typeof msg.conversation === 'string') {
    return { messageType: 'text', textContent: msg.conversation, mediaMeta: null };
  }
  if (msg.extendedTextMessage) {
    return {
      messageType: 'text',
      textContent: msg.extendedTextMessage.text ?? null,
      mediaMeta: null,
    };
  }
  if (msg.imageMessage) {
    return {
      messageType: 'image',
      textContent: msg.imageMessage.caption ?? null,
      mediaMeta: {
        mimetype: msg.imageMessage.mimetype ?? null,
        fileLength: msg.imageMessage.fileLength?.toString() ?? null,
        width: msg.imageMessage.width ?? null,
        height: msg.imageMessage.height ?? null,
      },
    };
  }
  if (msg.videoMessage) {
    return {
      messageType: 'video',
      textContent: msg.videoMessage.caption ?? null,
      mediaMeta: {
        mimetype: msg.videoMessage.mimetype ?? null,
        fileLength: msg.videoMessage.fileLength?.toString() ?? null,
        seconds: msg.videoMessage.seconds ?? null,
        gifPlayback: msg.videoMessage.gifPlayback ?? false,
      },
    };
  }
  if (msg.documentMessage) {
    return {
      messageType: 'document',
      textContent: msg.documentMessage.caption ?? null,
      mediaMeta: {
        mimetype: msg.documentMessage.mimetype ?? null,
        fileName: msg.documentMessage.fileName ?? null,
        fileLength: msg.documentMessage.fileLength?.toString() ?? null,
      },
    };
  }
  if (msg.audioMessage) {
    return {
      messageType: 'audio',
      textContent: null,
      mediaMeta: {
        mimetype: msg.audioMessage.mimetype ?? null,
        fileLength: msg.audioMessage.fileLength?.toString() ?? null,
        seconds: msg.audioMessage.seconds ?? null,
        ptt: msg.audioMessage.ptt ?? false,
      },
    };
  }
  if (msg.stickerMessage) {
    return {
      messageType: 'sticker',
      textContent: null,
      mediaMeta: {
        mimetype: msg.stickerMessage.mimetype ?? null,
        isAnimated: msg.stickerMessage.isAnimated ?? false,
      },
    };
  }
  if (msg.locationMessage) {
    return {
      messageType: 'location',
      textContent: msg.locationMessage.name ?? msg.locationMessage.address ?? null,
      mediaMeta: {
        degreesLatitude: msg.locationMessage.degreesLatitude ?? null,
        degreesLongitude: msg.locationMessage.degreesLongitude ?? null,
      },
    };
  }
  if (msg.contactMessage) {
    return {
      messageType: 'contact',
      textContent: msg.contactMessage.displayName ?? null,
      mediaMeta: null,
    };
  }
  if (msg.reactionMessage) {
    return {
      messageType: 'reaction',
      textContent: msg.reactionMessage.text ?? null,
      mediaMeta: {
        targetKey: msg.reactionMessage.key ?? null,
      },
    };
  }
  if (msg.buttonsResponseMessage) {
    return {
      messageType: 'buttons_response',
      textContent:
        msg.buttonsResponseMessage.selectedDisplayText ??
        msg.buttonsResponseMessage.selectedButtonId ??
        null,
      mediaMeta: {
        selectedButtonId: msg.buttonsResponseMessage.selectedButtonId ?? null,
      },
    };
  }
  if (msg.listResponseMessage) {
    return {
      messageType: 'list_response',
      textContent: msg.listResponseMessage.title ?? null,
      mediaMeta: {
        selectedRowId:
          msg.listResponseMessage.singleSelectReply?.selectedRowId ?? null,
      },
    };
  }
  if (msg.templateButtonReplyMessage) {
    return {
      messageType: 'template_button_reply',
      textContent: msg.templateButtonReplyMessage.selectedDisplayText ?? null,
      mediaMeta: {
        selectedId: msg.templateButtonReplyMessage.selectedId ?? null,
      },
    };
  }

  const keys = Object.keys(msg).filter((k) => k !== 'messageContextInfo');
  return {
    messageType: keys[0] ?? 'unknown',
    textContent: null,
    mediaMeta: null,
  };
}

function getBoomStatusCode(error: unknown): number | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const boom = error as Boom;
  return typeof boom.output?.statusCode === 'number'
    ? boom.output.statusCode
    : undefined;
}

/**
 * Orchestrates multiple concurrent Baileys v7 WhatsApp sessions backed by
 * PostgreSQL auth state, SSE event bus streaming, and webhook dispatch.
 */
export class SessionManager implements ISessionManager {
  private readonly runtimes = new Map<string, RuntimeSession>();
  private cachedVersion: { version: WAVersion; fetchedAt: number } | null = null;

  private async resolveWaVersion(): Promise<WAVersion> {
    const now = Date.now();
    if (
      this.cachedVersion &&
      now - this.cachedVersion.fetchedAt < VERSION_CACHE_TTL_MS
    ) {
      return this.cachedVersion.version;
    }

    try {
      const { version } = await fetchLatestBaileysVersion();
      this.cachedVersion = { version, fetchedAt: now };
      return version;
    } catch (err) {
      managerLogger.warn(
        { err, fallback: FALLBACK_WA_VERSION },
        'Failed to fetch latest Baileys version; using fallback',
      );
      this.cachedVersion = { version: FALLBACK_WA_VERSION, fetchedAt: now };
      return FALLBACK_WA_VERSION;
    }
  }

  private getOrCreateRuntime(
    sessionId: string,
    initialStatus: SessionStatus = 'DISCONNECTED',
  ): RuntimeSession {
    let runtime = this.runtimes.get(sessionId);
    if (!runtime) {
      runtime = {
        socket: null,
        qr: null,
        qrDataUrl: null,
        qrUpdatedAt: null,
        status: initialStatus,
        reconnectAttempts: 0,
        reconnectTimer: null,
        isStopping: false,
        pairingCode: null,
        generation: 0,
      };
      this.runtimes.set(sessionId, runtime);
    }
    return runtime;
  }

  private clearReconnectTimer(runtime: RuntimeSession): void {
    if (runtime.reconnectTimer) {
      clearTimeout(runtime.reconnectTimer);
      runtime.reconnectTimer = null;
    }
  }

  private toSessionSummary(row: SessionRow): SessionSummary {
    const runtime = this.runtimes.get(row.sessionId);
    return {
      id: row.id,
      sessionId: row.sessionId,
      label: row.label ?? null,
      tenantId: row.tenantId ?? null,
      phoneNumber: row.phoneNumber ?? null,
      jid: row.jid ?? null,
      pushName: row.pushName ?? null,
      status: (runtime?.status ?? row.status) as SessionStatus,
      authMethod: (row.authMethod as AuthMethod) || 'qr',
      webhookUrl: row.webhookUrl ?? null,
      webhookEvents: Array.isArray(row.webhookEvents)
        ? row.webhookEvents
        : DEFAULT_WEBHOOK_EVENTS,
      autoReconnect: row.autoReconnect,
      metadata: row.metadata ?? null,
      hasQr: Boolean(runtime?.qr),
      lastConnectedAt: row.lastConnectedAt?.toISOString() ?? null,
      lastDisconnectedAt: row.lastDisconnectedAt?.toISOString() ?? null,
      lastError: row.lastError ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private async fetchSessionRow(sessionId: string): Promise<SessionRow | null> {
    const db = getDb();
    const [row] = await db
      .select()
      .from(waSessions)
      .where(eq(waSessions.sessionId, sessionId))
      .limit(1);
    return row ?? null;
  }

  private async requireSessionRow(sessionId: string): Promise<SessionRow> {
    const row = await this.fetchSessionRow(sessionId);
    if (!row) {
      throw new SessionNotFoundError(sessionId);
    }
    return row;
  }

  private emitSessionEvent(
    session: SessionRow,
    eventName: WebhookEventName,
    data: Record<string, unknown>,
  ): void {
    const streamEvent: SessionStreamEvent = {
      event: eventName,
      sessionId: session.sessionId,
      timestamp: new Date().toISOString(),
      data,
    };

    sessionEventBus.emit(session.sessionId, streamEvent);
    webhookDispatcher.dispatch(session, eventName, data);
  }

  private async startSocket(sessionId: string): Promise<void> {
    const sessionRow = await this.requireSessionRow(sessionId);
    const runtime = this.getOrCreateRuntime(
      sessionId,
      sessionRow.status as SessionStatus,
    );

    this.clearReconnectTimer(runtime);
    runtime.isStopping = false;
    runtime.generation += 1;
    const generation = runtime.generation;

    if (runtime.socket) {
      const oldSocket = runtime.socket;
      runtime.socket = null;
      try {
        oldSocket.end(undefined);
      } catch {
        // Ignore teardown errors from replaced sockets
      }
    }

    const [{ state, saveCreds, clearAuth }, version] = await Promise.all([
      usePostgresAuthState(sessionId),
      this.resolveWaVersion(),
    ]);

    if (runtime.isStopping || runtime.generation !== generation) {
      return;
    }

    const db = getDb();
    const sock = makeWASocket({
      version,
      logger: baileysLogger,
      auth: {
        creds: state.creds,
        keys: makeCacheableSignalKeyStore(state.keys, baileysLogger),
      },
      browser: Browsers.ubuntu(env.WA_BROWSER_NAME),
      syncFullHistory: false,
      markOnlineOnConnect: false,
      getMessage: async (key) => {
        if (!key.remoteJid || !key.id) return undefined;
        try {
          const conditions: SQL[] = [
            eq(waMessages.sessionId, sessionId),
            eq(waMessages.remoteJid, key.remoteJid),
            eq(waMessages.waMessageId, key.id),
          ];
          if (typeof key.fromMe === 'boolean') {
            conditions.push(eq(waMessages.fromMe, key.fromMe));
          }

          const [found] = await db
            .select({ rawMessage: waMessages.rawMessage })
            .from(waMessages)
            .where(and(...conditions))
            .limit(1);

          if (!found?.rawMessage) return undefined;
          return deserializeBaileysData<proto.IMessage>(found.rawMessage);
        } catch (err) {
          managerLogger.warn(
            { sessionId, messageId: key.id, err },
            'Failed to load message for Baileys retry receipt',
          );
          return undefined;
        }
      },
    });

    runtime.socket = sock;
    runtime.status = 'INITIALIZING';

    sock.ev.on('creds.update', () => {
      if (runtime.generation !== generation) return;
      void saveCreds().catch((err) => {
        managerLogger.error({ sessionId, err }, 'Failed to persist auth creds');
      });
    });

    sock.ev.on('connection.update', (update) => {
      if (runtime.generation !== generation) return;
      void this.handleConnectionUpdate(
        sessionId,
        runtime,
        sock,
        update,
        clearAuth,
        generation,
      ).catch((err) => {
        managerLogger.error(
          { sessionId, err },
          'Unhandled error in connection.update handler',
        );
      });
    });

    sock.ev.on('messages.upsert', (upsert) => {
      if (runtime.generation !== generation) return;
      void this.handleMessagesUpsert(sessionId, upsert.messages).catch((err) => {
        managerLogger.error(
          { sessionId, err },
          'Unhandled error in messages.upsert handler',
        );
      });
    });

    sock.ev.on('messages.update', (updates) => {
      if (runtime.generation !== generation) return;
      void this.handleMessagesUpdate(sessionId, updates).catch((err) => {
        managerLogger.error(
          { sessionId, err },
          'Unhandled error in messages.update handler',
        );
      });
    });
  }

  private scheduleReconnect(
    sessionId: string,
    runtime: RuntimeSession,
    delayMs: number,
  ): void {
    this.clearReconnectTimer(runtime);
    runtime.reconnectTimer = setTimeout(() => {
      runtime.reconnectTimer = null;
      if (runtime.isStopping) return;

      void this.startSocket(sessionId).catch((err) => {
        managerLogger.error(
          { sessionId, err },
          'Scheduled reconnect attempt failed',
        );
      });
    }, delayMs);
  }

  private async handleConnectionUpdate(
    sessionId: string,
    runtime: RuntimeSession,
    sock: WASocket,
    update: {
      connection?: 'open' | 'connecting' | 'close';
      qr?: string;
      lastDisconnect?: { error?: Error | Boom | undefined };
    },
    clearAuth: () => Promise<void>,
    generation: number,
  ): Promise<void> {
    if (runtime.generation !== generation) return;

    const db = getDb();
    const latestSession = await this.fetchSessionRow(sessionId);
    if (!latestSession) return;

    if (update.qr) {
      let qrDataUrl: string | null = null;
      try {
        qrDataUrl = await QRCode.toDataURL(update.qr);
      } catch (err) {
        managerLogger.warn({ sessionId, err }, 'Failed to render QR data URL');
      }

      if (runtime.generation !== generation) return;

      const now = new Date();
      runtime.qr = update.qr;
      runtime.qrDataUrl = qrDataUrl;
      runtime.qrUpdatedAt = now;
      runtime.status = 'QR_READY';

      await db
        .update(waSessions)
        .set({ status: 'QR_READY', updatedAt: now })
        .where(eq(waSessions.sessionId, sessionId));

      this.emitSessionEvent(latestSession, 'session.qr', {
        status: 'QR_READY',
        qr: update.qr,
        qrDataUrl,
        updatedAt: now.toISOString(),
      });
    }

    if (update.connection === 'connecting') {
      const now = new Date();
      runtime.status = 'CONNECTING';

      await db
        .update(waSessions)
        .set({ status: 'CONNECTING', updatedAt: now })
        .where(eq(waSessions.sessionId, sessionId));

      this.emitSessionEvent(latestSession, 'session.connecting', {
        status: 'CONNECTING',
      });
    }

    if (update.connection === 'open') {
      const now = new Date();
      const jid = sock.user?.id ?? null;
      const phoneNumber = extractPhoneFromJid(jid);
      const pushName = sock.user?.name ?? null;

      runtime.reconnectAttempts = 0;
      runtime.qr = null;
      runtime.qrDataUrl = null;
      runtime.qrUpdatedAt = null;
      runtime.pairingCode = null;
      runtime.status = 'CONNECTED';

      const [updatedSession] = await db
        .update(waSessions)
        .set({
          status: 'CONNECTED',
          jid,
          phoneNumber,
          pushName,
          lastConnectedAt: now,
          lastError: null,
          updatedAt: now,
        })
        .where(eq(waSessions.sessionId, sessionId))
        .returning();

      this.emitSessionEvent(updatedSession ?? latestSession, 'session.connected', {
        status: 'CONNECTED',
        jid,
        phoneNumber,
        pushName,
        connectedAt: now.toISOString(),
      });
    }

    if (update.connection === 'close') {
      const now = new Date();
      const statusCode = getBoomStatusCode(update.lastDisconnect?.error);
      const errorMessage = update.lastDisconnect?.error?.message ?? null;

      runtime.socket = null;
      runtime.qr = null;
      runtime.qrDataUrl = null;
      runtime.qrUpdatedAt = null;

      if (runtime.isStopping) {
        runtime.status = 'DISCONNECTED';
        await db
          .update(waSessions)
          .set({
            status: 'DISCONNECTED',
            lastDisconnectedAt: now,
            lastError: errorMessage,
            updatedAt: now,
          })
          .where(eq(waSessions.sessionId, sessionId));

        this.emitSessionEvent(latestSession, 'session.disconnected', {
          status: 'DISCONNECTED',
          statusCode: statusCode ?? null,
          reason: 'stopped',
          error: errorMessage,
        });
        return;
      }

      if (statusCode === DisconnectReason.loggedOut) {
        runtime.status = 'LOGGED_OUT';
        runtime.pairingCode = null;
        this.clearReconnectTimer(runtime);

        try {
          await clearAuth();
        } catch (err) {
          managerLogger.error(
            { sessionId, err },
            'Failed to clear auth state after logout disconnect',
          );
        }

        const [updatedSession] = await db
          .update(waSessions)
          .set({
            status: 'LOGGED_OUT',
            jid: null,
            phoneNumber: null,
            pushName: null,
            lastDisconnectedAt: now,
            lastError: errorMessage ?? 'Logged out',
            updatedAt: now,
          })
          .where(eq(waSessions.sessionId, sessionId))
          .returning();

        this.emitSessionEvent(
          updatedSession ?? latestSession,
          'session.logged_out',
          {
            status: 'LOGGED_OUT',
            statusCode,
            error: errorMessage,
          },
        );
        return;
      }

      runtime.status = 'DISCONNECTED';
      await db
        .update(waSessions)
        .set({
          status: 'DISCONNECTED',
          lastDisconnectedAt: now,
          lastError: errorMessage,
          updatedAt: now,
        })
        .where(eq(waSessions.sessionId, sessionId));

      let reconnecting = false;
      let reconnectDelayMs: number | null = null;

      if (statusCode === DisconnectReason.restartRequired) {
        reconnecting = true;
        reconnectDelayMs = RESTART_REQUIRED_DELAY_MS;
        managerLogger.info(
          { sessionId, statusCode, delayMs: reconnectDelayMs },
          'Restart required after pairing; reconnecting quickly',
        );
        this.scheduleReconnect(sessionId, runtime, reconnectDelayMs);
      } else if (
        latestSession.autoReconnect &&
        runtime.reconnectAttempts < MAX_RECONNECT_ATTEMPTS
      ) {
        reconnecting = true;
        const attempt = runtime.reconnectAttempts;
        runtime.reconnectAttempts += 1;
        reconnectDelayMs = Math.min(MAX_RECONNECT_DELAY_MS, 1000 * 2 ** attempt);
        managerLogger.warn(
          {
            sessionId,
            statusCode,
            attempt: runtime.reconnectAttempts,
            maxAttempts: MAX_RECONNECT_ATTEMPTS,
            delayMs: reconnectDelayMs,
          },
          'Connection closed; scheduling exponential backoff reconnect',
        );
        this.scheduleReconnect(sessionId, runtime, reconnectDelayMs);
      } else if (latestSession.autoReconnect) {
        managerLogger.error(
          { sessionId, statusCode, attempts: runtime.reconnectAttempts },
          'Max reconnect attempts reached; stopping auto-reconnect',
        );
      }

      this.emitSessionEvent(latestSession, 'session.disconnected', {
        status: 'DISCONNECTED',
        statusCode: statusCode ?? null,
        error: errorMessage,
        reconnecting,
        reconnectDelayMs,
      });
    }
  }

  private async handleMessagesUpsert(
    sessionId: string,
    messages: WAMessage[],
  ): Promise<void> {
    if (messages.length === 0) return;

    const db = getDb();
    const sessionRow = await this.fetchSessionRow(sessionId);
    if (!sessionRow) return;

    for (const msg of messages) {
      const waMessageId = msg.key?.id;
      const remoteJid = msg.key?.remoteJid;
      if (!waMessageId || !remoteJid) continue;

      const fromMe = Boolean(msg.key.fromMe);
      const participantJid = msg.key.participant ?? null;
      const direction = fromMe ? 'outbound' : 'inbound';
      const extracted = extractMessageDetails(msg.message);
      const messageTimestamp = toTimestampDate(msg.messageTimestamp) ?? new Date();
      const rawMessage = msg.message ? serializeBaileysData(msg.message) : null;
      const now = new Date();

      try {
        await db
          .insert(waMessages)
          .values({
            sessionId,
            waMessageId,
            remoteJid,
            participantJid,
            fromMe,
            direction,
            messageType: extracted.messageType,
            textContent: extracted.textContent,
            mediaMeta: extracted.mediaMeta,
            rawMessage,
            status: fromMe ? 'SENT' : 'RECEIVED',
            messageTimestamp,
            createdAt: now,
            updatedAt: now,
          })
          .onConflictDoNothing({
            target: [
              waMessages.sessionId,
              waMessages.remoteJid,
              waMessages.waMessageId,
              waMessages.fromMe,
            ],
          });
      } catch (err) {
        managerLogger.warn(
          { sessionId, waMessageId, remoteJid, err },
          'Failed to persist upserted WhatsApp message',
        );
      }

      if (!fromMe && remoteJid !== 'status@broadcast') {
        this.emitSessionEvent(sessionRow, 'message.received', {
          messageId: waMessageId,
          remoteJid,
          participantJid,
          senderPhone: extractPhoneFromJid(participantJid ?? remoteJid),
          pushName: msg.pushName ?? null,
          messageType: extracted.messageType,
          text: extracted.textContent,
          mediaMeta: extracted.mediaMeta,
          timestamp: messageTimestamp.toISOString(),
        });
      }
    }
  }

  private async handleMessagesUpdate(
    sessionId: string,
    updates: Array<{ key: proto.IMessageKey; update: Partial<WAMessage> }>,
  ): Promise<void> {
    if (updates.length === 0) return;

    const db = getDb();
    const sessionRow = await this.fetchSessionRow(sessionId);
    if (!sessionRow) return;

    for (const item of updates) {
      const waMessageId = item.key?.id;
      const remoteJid = item.key?.remoteJid;
      const numericStatus = item.update?.status;
      if (!waMessageId || !remoteJid || typeof numericStatus !== 'number') {
        continue;
      }

      const mappedStatus = BAILEYS_STATUS_MAP[numericStatus];
      if (!mappedStatus) continue;

      const conditions: SQL[] = [
        eq(waMessages.sessionId, sessionId),
        eq(waMessages.remoteJid, remoteJid),
        eq(waMessages.waMessageId, waMessageId),
      ];
      if (typeof item.key.fromMe === 'boolean') {
        conditions.push(eq(waMessages.fromMe, item.key.fromMe));
      }

      let externalRef: string | null = null;
      try {
        const [updated] = await db
          .update(waMessages)
          .set({
            status: mappedStatus,
            updatedAt: new Date(),
          })
          .where(and(...conditions))
          .returning({ externalRef: waMessages.externalRef });
        externalRef = updated?.externalRef ?? null;
      } catch (err) {
        managerLogger.warn(
          { sessionId, waMessageId, mappedStatus, err },
          'Failed to update message status in database',
        );
      }

      this.emitSessionEvent(sessionRow, 'message.status', {
        messageId: waMessageId,
        remoteJid,
        fromMe: Boolean(item.key.fromMe),
        status: mappedStatus,
        statusCode: numericStatus,
        externalRef,
      });
    }
  }

  private requireConnectedSocket(sessionId: string): WASocket {
    const runtime = this.runtimes.get(sessionId);
    if (!runtime || !runtime.socket || runtime.status !== 'CONNECTED') {
      throw new SessionNotConnectedError(sessionId, runtime?.status);
    }
    return runtime.socket;
  }

  private async stopRuntime(sessionId: string): Promise<void> {
    const runtime = this.runtimes.get(sessionId);
    if (!runtime) return;

    runtime.isStopping = true;
    runtime.generation += 1;
    this.clearReconnectTimer(runtime);

    const sock = runtime.socket;
    runtime.socket = null;
    runtime.qr = null;
    runtime.qrDataUrl = null;
    runtime.qrUpdatedAt = null;

    if (sock) {
      try {
        sock.end(undefined);
      } catch (err) {
        managerLogger.warn(
          { sessionId, err },
          'Error while closing Baileys socket',
        );
      }
    }
  }

  private async loadQuotedMessage(
    sessionId: string,
    remoteJid: string,
    quotedMessageId: string,
  ): Promise<WAMessage | undefined> {
    try {
      const db = getDb();
      const [row] = await db
        .select({
          waMessageId: waMessages.waMessageId,
          remoteJid: waMessages.remoteJid,
          fromMe: waMessages.fromMe,
          participantJid: waMessages.participantJid,
          rawMessage: waMessages.rawMessage,
        })
        .from(waMessages)
        .where(
          and(
            eq(waMessages.sessionId, sessionId),
            eq(waMessages.remoteJid, remoteJid),
            eq(waMessages.waMessageId, quotedMessageId),
          ),
        )
        .limit(1);

      if (!row?.rawMessage) return undefined;
      return {
        key: {
          remoteJid: row.remoteJid,
          id: row.waMessageId,
          fromMe: row.fromMe,
          participant: row.participantJid ?? undefined,
        },
        message: deserializeBaileysData<proto.IMessage>(row.rawMessage),
      };
    } catch (err) {
      managerLogger.warn(
        { sessionId, quotedMessageId, err },
        'Failed to load quoted message',
      );
      return undefined;
    }
  }

  async restoreSessionsOnBoot(): Promise<void> {
    if (!env.WA_AUTO_RESTORE_ON_BOOT) {
      managerLogger.info('WA_AUTO_RESTORE_ON_BOOT is disabled; skipping restore');
      return;
    }

    let sessionsToRestore: SessionRow[] = [];
    try {
      const db = getDb();
      sessionsToRestore = await db
        .select()
        .from(waSessions)
        .where(
          and(
            eq(waSessions.autoReconnect, true),
            ne(waSessions.status, 'LOGGED_OUT'),
            isNotNull(waSessions.authCreds),
          ),
        );
    } catch (err) {
      managerLogger.warn(
        { err },
        'Unable to query sessions for boot restore (DB may be unavailable); continuing boot',
      );
      return;
    }

    if (sessionsToRestore.length === 0) {
      managerLogger.info('No persisted WhatsApp sessions to restore on boot');
      return;
    }

    managerLogger.info(
      { count: sessionsToRestore.length },
      'Restoring persisted WhatsApp sessions on boot',
    );

    for (let i = 0; i < sessionsToRestore.length; i++) {
      const row = sessionsToRestore[i];
      if (!row) continue;

      if (i > 0) {
        await sleep(BOOT_RESTORE_STAGGER_MS);
      }

      try {
        await this.startSocket(row.sessionId);
      } catch (err) {
        managerLogger.error(
          { sessionId: row.sessionId, err },
          'Failed to restore WhatsApp session on boot',
        );
      }
    }
  }

  async shutdownAll(): Promise<void> {
    const sessionIds = Array.from(this.runtimes.keys());
    managerLogger.info(
      { count: sessionIds.length },
      'Shutting down all active WhatsApp sessions',
    );

    await Promise.allSettled(sessionIds.map((id) => this.stopRuntime(id)));
  }

  async createSession(input: CreateSessionInput): Promise<SessionSummary> {
    const db = getDb();
    const normalizedPhone = input.phoneNumber
      ? normalizePhoneNumber(input.phoneNumber)
      : null;

    const [created] = await db
      .insert(waSessions)
      .values({
        sessionId: input.sessionId.trim(),
        label: input.label ?? null,
        tenantId: input.tenantId ?? null,
        authMethod: input.authMethod ?? 'qr',
        phoneNumber: normalizedPhone,
        webhookUrl: input.webhookUrl ?? null,
        webhookSecret: input.webhookSecret ?? null,
        webhookEvents: input.webhookEvents ?? DEFAULT_WEBHOOK_EVENTS,
        autoReconnect: input.autoReconnect ?? true,
        metadata: input.metadata ?? null,
        status: 'INITIALIZING',
      })
      .returning();

    if (!created) {
      throw new Error(`Failed to create session "${input.sessionId}".`);
    }

    await this.startSocket(created.sessionId);
    const refreshed = await this.fetchSessionRow(created.sessionId);
    return this.toSessionSummary(refreshed ?? created);
  }

  async listSessions(filter?: {
    tenantId?: string;
    status?: SessionStatus;
  }): Promise<SessionSummary[]> {
    const db = getDb();
    const conditions: SQL[] = [];

    if (filter?.tenantId) {
      conditions.push(eq(waSessions.tenantId, filter.tenantId));
    }
    if (filter?.status) {
      conditions.push(eq(waSessions.status, filter.status));
    }

    const rows =
      conditions.length > 0
        ? await db
            .select()
            .from(waSessions)
            .where(and(...conditions))
            .orderBy(desc(waSessions.createdAt))
        : await db
            .select()
            .from(waSessions)
            .orderBy(desc(waSessions.createdAt));

    return rows.map((row) => this.toSessionSummary(row));
  }

  async getSession(sessionId: string): Promise<SessionSummary | null> {
    const row = await this.fetchSessionRow(sessionId);
    return row ? this.toSessionSummary(row) : null;
  }

  async getQr(sessionId: string): Promise<QrResult> {
    const row = await this.requireSessionRow(sessionId);
    const runtime = this.runtimes.get(sessionId);

    return {
      sessionId: row.sessionId,
      status: (runtime?.status ?? row.status) as SessionStatus,
      qr: runtime?.qr ?? null,
      qrDataUrl: runtime?.qrDataUrl ?? null,
      updatedAt: runtime?.qrUpdatedAt?.toISOString() ?? null,
    };
  }

  async requestPairingCode(
    sessionId: string,
    phoneNumber: string,
  ): Promise<PairingCodeResult> {
    const row = await this.requireSessionRow(sessionId);
    const normalizedPhone = normalizePhoneNumber(phoneNumber);

    let runtime = this.runtimes.get(sessionId);
    if (!runtime?.socket) {
      await this.startSocket(sessionId);
      await sleep(1000);
      runtime = this.runtimes.get(sessionId);
    }

    if (!runtime?.socket) {
      throw new Error(`Socket is not initialized for session "${sessionId}".`);
    }

    const pairingCode = await runtime.socket.requestPairingCode(normalizedPhone);
    const now = new Date();
    runtime.pairingCode = pairingCode;
    runtime.status = 'PAIRING_CODE_READY';

    const db = getDb();
    const [updated] = await db
      .update(waSessions)
      .set({
        status: 'PAIRING_CODE_READY',
        phoneNumber: normalizedPhone,
        authMethod: 'pairing_code',
        updatedAt: now,
      })
      .where(eq(waSessions.sessionId, sessionId))
      .returning();

    this.emitSessionEvent(updated ?? row, 'session.pairing_code', {
      status: 'PAIRING_CODE_READY',
      phoneNumber: normalizedPhone,
      pairingCode,
    });

    return {
      sessionId,
      phoneNumber: normalizedPhone,
      pairingCode,
    };
  }

  async restartSession(sessionId: string): Promise<SessionSummary> {
    await this.requireSessionRow(sessionId);
    await this.stopRuntime(sessionId);

    const runtime = this.getOrCreateRuntime(sessionId);
    runtime.reconnectAttempts = 0;

    await this.startSocket(sessionId);
    const refreshed = await this.requireSessionRow(sessionId);
    return this.toSessionSummary(refreshed);
  }

  async disconnectSession(sessionId: string): Promise<SessionSummary> {
    const row = await this.requireSessionRow(sessionId);
    await this.stopRuntime(sessionId);

    const runtime = this.getOrCreateRuntime(sessionId);
    runtime.status = 'DISCONNECTED';

    const now = new Date();
    const db = getDb();
    const [updated] = await db
      .update(waSessions)
      .set({
        status: 'DISCONNECTED',
        lastDisconnectedAt: now,
        updatedAt: now,
      })
      .where(eq(waSessions.sessionId, sessionId))
      .returning();

    this.emitSessionEvent(updated ?? row, 'session.disconnected', {
      status: 'DISCONNECTED',
      reason: 'manual_disconnect',
    });

    return this.toSessionSummary(updated ?? row);
  }

  async logoutSession(sessionId: string): Promise<void> {
    const row = await this.requireSessionRow(sessionId);
    const runtime = this.runtimes.get(sessionId);

    if (runtime) {
      runtime.isStopping = true;
      runtime.generation += 1;
      this.clearReconnectTimer(runtime);

      if (runtime.socket) {
        const sock = runtime.socket;
        runtime.socket = null;
        try {
          await sock.logout();
        } catch (err) {
          managerLogger.warn(
            { sessionId, err },
            'Error during Baileys socket logout; proceeding to clear auth',
          );
          try {
            sock.end(undefined);
          } catch {
            // Ignore teardown errors
          }
        }
      }

      runtime.qr = null;
      runtime.qrDataUrl = null;
      runtime.qrUpdatedAt = null;
      runtime.pairingCode = null;
      runtime.status = 'LOGGED_OUT';
    }

    const { clearAuth } = await usePostgresAuthState(sessionId);
    await clearAuth();

    const now = new Date();
    const db = getDb();
    const [updated] = await db
      .update(waSessions)
      .set({
        status: 'LOGGED_OUT',
        jid: null,
        phoneNumber: null,
        pushName: null,
        lastDisconnectedAt: now,
        updatedAt: now,
      })
      .where(eq(waSessions.sessionId, sessionId))
      .returning();

    this.emitSessionEvent(updated ?? row, 'session.logged_out', {
      status: 'LOGGED_OUT',
      reason: 'manual_logout',
    });
  }

  async deleteSession(sessionId: string): Promise<void> {
    await this.requireSessionRow(sessionId);
    await this.stopRuntime(sessionId);
    this.runtimes.delete(sessionId);

    const db = getDb();
    await db.delete(waSessions).where(eq(waSessions.sessionId, sessionId));
  }

  async updateWebhook(
    sessionId: string,
    input: UpdateWebhookInput,
  ): Promise<SessionSummary> {
    await this.requireSessionRow(sessionId);

    const updateValues: Partial<typeof waSessions.$inferInsert> = {
      webhookUrl: input.webhookUrl,
      updatedAt: new Date(),
    };
    if (input.webhookSecret !== undefined) {
      updateValues.webhookSecret = input.webhookSecret;
    }
    if (input.webhookEvents !== undefined) {
      updateValues.webhookEvents = input.webhookEvents;
    }

    const db = getDb();
    const [updated] = await db
      .update(waSessions)
      .set(updateValues)
      .where(eq(waSessions.sessionId, sessionId))
      .returning();

    if (!updated) {
      throw new SessionNotFoundError(sessionId);
    }

    return this.toSessionSummary(updated);
  }

  async sendText(
    sessionId: string,
    input: SendTextInput,
  ): Promise<SendMessageResult> {
    const sessionRow = await this.requireSessionRow(sessionId);
    const sock = this.requireConnectedSocket(sessionId);
    const toJid = toUserJid(input.to);

    if (input.typingDelayMs && input.typingDelayMs > 0) {
      try {
        await sock.sendPresenceUpdate('composing', toJid);
        await sleep(input.typingDelayMs);
        await sock.sendPresenceUpdate('paused', toJid);
      } catch (err) {
        managerLogger.debug(
          { sessionId, toJid, err },
          'Failed to send typing presence update; continuing with message send',
        );
      }
    }

    const quoted = input.quotedMessageId
      ? await this.loadQuotedMessage(sessionId, toJid, input.quotedMessageId)
      : undefined;

    const sent = await sock.sendMessage(
      toJid,
      { text: input.text },
      quoted ? { quoted } : undefined,
    );

    const messageId = sent?.key?.id ?? randomUUID();
    const now = new Date();
    const db = getDb();

    await db
      .insert(waMessages)
      .values({
        sessionId,
        waMessageId: messageId,
        remoteJid: sent?.key?.remoteJid ?? toJid,
        fromMe: true,
        direction: 'outbound',
        messageType: 'text',
        textContent: input.text,
        rawMessage: sent?.message ? serializeBaileysData(sent.message) : null,
        status: 'SENT',
        externalRef: input.externalRef ?? null,
        messageTimestamp: toTimestampDate(sent?.messageTimestamp) ?? now,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [
          waMessages.sessionId,
          waMessages.remoteJid,
          waMessages.waMessageId,
          waMessages.fromMe,
        ],
        set: {
          externalRef: input.externalRef ?? null,
          textContent: input.text,
          rawMessage: sent?.message ? serializeBaileysData(sent.message) : null,
          status: 'SENT',
          updatedAt: now,
        },
      });

    this.emitSessionEvent(sessionRow, 'message.sent', {
      messageId,
      toJid,
      type: 'text',
      text: input.text,
      externalRef: input.externalRef ?? null,
      status: 'SENT',
    });

    return {
      messageId,
      toJid,
      status: 'SENT',
      ...(input.externalRef ? { externalRef: input.externalRef } : {}),
    };
  }

  async sendMedia(
    sessionId: string,
    input: SendMediaInput,
  ): Promise<SendMediaResult> {
    const sessionRow = await this.requireSessionRow(sessionId);
    const sock = this.requireConnectedSocket(sessionId);
    const toJid = toUserJid(input.to);

    if (!input.mediaUrl && !input.mediaBase64) {
      throw new Error('Either mediaUrl or mediaBase64 must be provided.');
    }

    const mediaSource = input.mediaUrl
      ? { url: input.mediaUrl }
      : parseBase64Payload(input.mediaBase64!);

    let content: AnyMediaMessageContent;
    switch (input.type) {
      case 'image':
        content = {
          image: mediaSource,
          caption: input.caption,
          ...(input.mimeType ? { mimetype: input.mimeType } : {}),
        };
        break;
      case 'video':
        content = {
          video: mediaSource,
          caption: input.caption,
          ...(input.mimeType ? { mimetype: input.mimeType } : {}),
        };
        break;
      case 'document':
        content = {
          document: mediaSource,
          mimetype: input.mimeType || 'application/octet-stream',
          fileName: input.fileName || 'document',
          caption: input.caption,
        };
        break;
      case 'audio':
        content = {
          audio: mediaSource,
          ptt: input.ptt ?? false,
          ...(input.mimeType ? { mimetype: input.mimeType } : {}),
        };
        break;
    }

    const sent = await sock.sendMessage(toJid, content);
    const messageId = sent?.key?.id ?? randomUUID();
    const now = new Date();
    const mediaMeta: Record<string, unknown> = {
      type: input.type,
      mimeType: input.mimeType ?? null,
      fileName: input.fileName ?? null,
      mediaUrl: input.mediaUrl ?? null,
      ptt: input.ptt ?? false,
    };

    const db = getDb();
    await db
      .insert(waMessages)
      .values({
        sessionId,
        waMessageId: messageId,
        remoteJid: sent?.key?.remoteJid ?? toJid,
        fromMe: true,
        direction: 'outbound',
        messageType: input.type,
        textContent: input.caption ?? null,
        mediaMeta,
        rawMessage: sent?.message ? serializeBaileysData(sent.message) : null,
        status: 'SENT',
        externalRef: input.externalRef ?? null,
        messageTimestamp: toTimestampDate(sent?.messageTimestamp) ?? now,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [
          waMessages.sessionId,
          waMessages.remoteJid,
          waMessages.waMessageId,
          waMessages.fromMe,
        ],
        set: {
          externalRef: input.externalRef ?? null,
          textContent: input.caption ?? null,
          mediaMeta,
          rawMessage: sent?.message ? serializeBaileysData(sent.message) : null,
          status: 'SENT',
          updatedAt: now,
        },
      });

    this.emitSessionEvent(sessionRow, 'message.sent', {
      messageId,
      toJid,
      type: input.type,
      caption: input.caption ?? null,
      mediaMeta,
      externalRef: input.externalRef ?? null,
      status: 'SENT',
    });

    return {
      messageId,
      toJid,
      status: 'SENT',
      type: input.type,
      ...(input.externalRef ? { externalRef: input.externalRef } : {}),
    };
  }

  async sendBulk(
    sessionId: string,
    input: SendBulkInput,
  ): Promise<SendBulkResult> {
    await this.requireSessionRow(sessionId);
    this.requireConnectedSocket(sessionId);

    const batchId = randomUUID();
    const minDelayMs = input.minDelayMs ?? DEFAULT_BULK_MIN_DELAY_MS;
    const maxDelayMs = Math.max(
      minDelayMs,
      input.maxDelayMs ?? DEFAULT_BULK_MAX_DELAY_MS,
    );
    const items = [...input.messages];

    void (async () => {
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (!item) continue;

        if (i > 0) {
          await sleep(randomIntBetween(minDelayMs, maxDelayMs));
        }

        try {
          if (item.type && (item.mediaUrl || item.mediaBase64)) {
            await this.sendMedia(sessionId, {
              to: item.to,
              type: item.type,
              mediaUrl: item.mediaUrl,
              mediaBase64: item.mediaBase64,
              mimeType: item.mimeType,
              fileName: item.fileName,
              caption: item.caption ?? item.text,
              externalRef: item.externalRef,
            });
          } else if (item.text) {
            await this.sendText(sessionId, {
              to: item.to,
              text: item.text,
              externalRef: item.externalRef,
              typingDelayMs: item.typingDelayMs,
            });
          } else {
            managerLogger.warn(
              { sessionId, batchId, index: i, to: item.to },
              'Skipping bulk message item with neither text nor media payload',
            );
          }
        } catch (err) {
          managerLogger.error(
            { sessionId, batchId, index: i, to: item.to, err },
            'Failed to send bulk message item',
          );
        }
      }

      managerLogger.info(
        { sessionId, batchId, total: items.length },
        'Bulk message batch finished',
      );
    })();

    return {
      batchId,
      total: items.length,
      queued: true,
    };
  }

  async listMessages(
    sessionId: string,
    filter?: MessageFilterInput,
  ): Promise<{ items: unknown[]; limit: number; offset: number }> {
    await this.requireSessionRow(sessionId);

    const limit = Math.min(200, Math.max(1, filter?.limit ?? 50));
    const offset = Math.max(0, filter?.offset ?? 0);

    const conditions: SQL[] = [eq(waMessages.sessionId, sessionId)];
    if (filter?.externalRef) {
      conditions.push(eq(waMessages.externalRef, filter.externalRef));
    }
    if (filter?.direction) {
      conditions.push(eq(waMessages.direction, filter.direction));
    }

    const db = getDb();
    const rows = await db
      .select({
        id: waMessages.id,
        sessionId: waMessages.sessionId,
        waMessageId: waMessages.waMessageId,
        remoteJid: waMessages.remoteJid,
        participantJid: waMessages.participantJid,
        fromMe: waMessages.fromMe,
        direction: waMessages.direction,
        messageType: waMessages.messageType,
        textContent: waMessages.textContent,
        mediaMeta: waMessages.mediaMeta,
        status: waMessages.status,
        errorMessage: waMessages.errorMessage,
        externalRef: waMessages.externalRef,
        messageTimestamp: waMessages.messageTimestamp,
        createdAt: waMessages.createdAt,
        updatedAt: waMessages.updatedAt,
      })
      .from(waMessages)
      .where(and(...conditions))
      .orderBy(desc(waMessages.createdAt))
      .limit(limit)
      .offset(offset);

    return { items: rows, limit, offset };
  }

  async checkContacts(
    sessionId: string,
    phones: string[],
  ): Promise<ContactCheckResult[]> {
    await this.requireSessionRow(sessionId);
    const sock = this.requireConnectedSocket(sessionId);

    if (phones.length === 0) {
      return [];
    }

    const normalizedTargets = phones.map((input) => ({
      input,
      jid: toUserJid(input),
    }));

    const jids = normalizedTargets.map((item) => item.jid);
    const results = (await sock.onWhatsApp(...jids)) ?? [];

    const existsByJid = new Map<string, { jid: string; exists: boolean }>();
    for (const entry of results) {
      existsByJid.set(entry.jid, entry);
      const phone = extractPhoneFromJid(entry.jid);
      if (phone) {
        existsByJid.set(`${phone}@s.whatsapp.net`, entry);
      }
    }

    return normalizedTargets.map(({ input, jid }) => {
      const matched = existsByJid.get(jid);
      return {
        input,
        jid: matched?.jid ?? jid,
        exists: Boolean(matched?.exists),
      };
    });
  }

  subscribeEvents(
    sessionId: string,
    listener: (ev: SessionStreamEvent) => void,
  ): () => void {
    return sessionEventBus.subscribe(sessionId, listener);
  }

  getActiveCount(): number {
    let count = 0;
    for (const runtime of this.runtimes.values()) {
      if (runtime.status === 'CONNECTED' && runtime.socket !== null) {
        count += 1;
      }
    }
    return count;
  }
}

export const sessionManager = new SessionManager();
