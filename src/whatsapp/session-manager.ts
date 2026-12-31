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
import { and, desc, eq, isNotNull, lte, ne, type SQL } from 'drizzle-orm';
import QRCode from 'qrcode';
import { env } from '../config/env.ts';
import { getDb } from '../db/client.ts';
import { waMessages, waSessions } from '../db/schema.ts';
import { resolveSessionExpiresAt } from '../utils/session-expiry.ts';
import {
  DEFAULT_WEBHOOK_EVENTS,
  type AuthMethod,
  type CompactMemoryResult,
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
  type SessionMemoryMetrics,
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
import { createChildLogger, previewText } from '../utils/logger.ts';
import { sessionEventBus } from './event-bus.ts';
import {
  deserializeBaileysData,
  serializeBaileysData,
  usePostgresAuthState,
} from './postgres-auth-state.ts';
import {
  CompactSocketCache,
  computeSessionMemoryMap,
  MeasuredSignalCacheStore,
  runCompactGc,
  type SessionMemoryInput,
} from './session-memory.ts';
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

export class SessionExpiredError extends Error {
  readonly statusCode = 409;

  constructor(sessionId: string) {
    super(`Session "${sessionId}" has expired. Create a new session to continue.`);
    this.name = 'SessionExpiredError';
  }
}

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

export class EngineMemoryLimitError extends Error {
  readonly statusCode = 503;

  constructor(rssMb: number, limitMb: number) {
    super(
      `Batas RAM engine tercapai (${rssMb.toFixed(1)} MB / ${limitMb} MB). Hentikan sesi idle atau tekan Optimalkan RAM terlebih dahulu.`,
    );
    this.name = 'EngineMemoryLimitError';
  }
}

const MEMORY_GOVERNOR_INTERVAL_MS = 10_000;
const EXPIRY_SWEEP_INTERVAL_MS = 60_000;
const MEMORY_TIER1_RATIO = 0.7;
const MEMORY_TIER2_RATIO = 0.85;
const MEMORY_ADMISSION_HEADROOM_MB = 12;

function round2(value: number): number {
  return Math.round(value * 100) / 100;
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
  signalCache: MeasuredSignalCacheStore;
  msgRetryCounterCache: CompactSocketCache;
  userDevicesCache: CompactSocketCache;
  callOfferCache: CompactSocketCache;
  credsBytes: number;
  pendingSendCount: number;
  // ponytail: hanya di memori; hilang jika server restart sebelum QR di-scan.
  welcomeMessage: string | null;
  startRssDeltaBytes: number;
  lastActivityAt: number;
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

export interface HumanTypingBurst {
  composingMs: number;
  pauseAfterMs: number;
}

export interface HumanTypingPlan {
  preReadPauseMs: number;
  bursts: HumanTypingBurst[];
}

export function buildHumanTypingPlan(
  textLength: number,
  customDelayMs?: number,
): HumanTypingPlan {
  if (customDelayMs !== undefined && customDelayMs > 0) {
    return {
      preReadPauseMs: 300,
      bursts: [
        {
          composingMs: Math.max(200, Math.round(customDelayMs * 0.75)),
          pauseAfterMs: Math.max(150, Math.round(customDelayMs * 0.25)),
        },
      ],
    };
  }

  const safeLen = Math.max(1, textLength);
  const preReadPauseMs = randomIntBetween(350, 750);
  const totalComposingMs = Math.min(
    5500,
    Math.max(1200, safeLen * randomIntBetween(45, 70)),
  );

  if (safeLen > 25) {
    const firstRatio = randomIntBetween(55, 65) / 100;
    const firstComposingMs = Math.round(totalComposingMs * firstRatio);
    const secondComposingMs = Math.max(400, totalComposingMs - firstComposingMs);
    return {
      preReadPauseMs,
      bursts: [
        {
          composingMs: firstComposingMs,
          pauseAfterMs: randomIntBetween(650, 1300),
        },
        {
          composingMs: secondComposingMs,
          pauseAfterMs: randomIntBetween(500, 950),
        },
      ],
    };
  }

  return {
    preReadPauseMs,
    bursts: [
      {
        composingMs: randomIntBetween(1100, 1800),
        pauseAfterMs: randomIntBetween(450, 850),
      },
    ],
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
  private readonly sendQueues = new Map<string, Promise<void>>();
  private cachedVersion: { version: WAVersion; fetchedAt: number } | null = null;
  private memoryGovernorTimer: ReturnType<typeof setInterval> | null = null;
  private expiryTimer: ReturnType<typeof setInterval> | null = null;
  private isEnforcingMemory = false;

  constructor() {
    this.memoryGovernorTimer = setInterval(() => {
      void this.enforceMemoryBudget('periodic').catch((err) => {
        managerLogger.warn({ err }, 'Periodic memory governor check failed');
      });
    }, MEMORY_GOVERNOR_INTERVAL_MS);
    this.memoryGovernorTimer.unref?.();

    this.expiryTimer = setInterval(() => {
      void this.expireDueSessions();
    }, EXPIRY_SWEEP_INTERVAL_MS);
    this.expiryTimer.unref?.();
  }

  private trimAllSessionCaches(fraction: number): number {
    let evicted = 0;
    for (const runtime of this.runtimes.values()) {
      evicted += runtime.signalCache.trimOldest(fraction);
      evicted += runtime.msgRetryCounterCache.trimOldest(fraction);
      evicted += runtime.userDevicesCache.trimOldest(fraction);
      evicted += runtime.callOfferCache.trimOldest(fraction);
    }
    return evicted;
  }

  private flushAllSessionCaches(): number {
    let flushed = 0;
    for (const runtime of this.runtimes.values()) {
      flushed += runtime.signalCache.entryCount;
      flushed += runtime.msgRetryCounterCache.entryCount;
      flushed += runtime.userDevicesCache.entryCount;
      flushed += runtime.callOfferCache.entryCount;
      runtime.signalCache.flushAll();
      runtime.msgRetryCounterCache.flushAll();
      runtime.userDevicesCache.flushAll();
      runtime.callOfferCache.flushAll();

      if (runtime.status === 'CONNECTED') {
        runtime.qr = null;
        runtime.qrDataUrl = null;
        runtime.qrUpdatedAt = null;
      }
    }
    return flushed;
  }

  compactMemoryNow(): CompactMemoryResult {
    const beforeRssMb = round2(process.memoryUsage().rss / (1024 * 1024));
    const flushedCaches = this.flushAllSessionCaches();
    runCompactGc(true);
    const afterRssMb = round2(process.memoryUsage().rss / (1024 * 1024));
    const freedMb = round2(Math.max(0, beforeRssMb - afterRssMb));

    managerLogger.info(
      {
        beforeRssMb,
        afterRssMb,
        freedMb,
        flushedCaches,
        maxEngineRamMb: env.MAX_ENGINE_RAM_MB,
      },
      '[RAM-GOV] Optimasi RAM manual selesai',
    );

    return {
      beforeRssMb,
      afterRssMb,
      freedMb,
      flushedCaches,
      maxEngineRamMb: env.MAX_ENGINE_RAM_MB,
    };
  }

  private async enforceMemoryBudget(
    reason: 'periodic' | 'admission',
  ): Promise<void> {
    if (reason === 'periodic' && this.isEnforcingMemory) {
      return;
    }

    if (reason === 'periodic') {
      this.isEnforcingMemory = true;
    }

    try {
      const limitMb = env.MAX_ENGINE_RAM_MB;
      const rssMb = () => process.memoryUsage().rss / (1024 * 1024);

      if (rssMb() >= limitMb * MEMORY_TIER1_RATIO) {
        const evicted = this.trimAllSessionCaches(0.5);
        runCompactGc(false);
        managerLogger.info(
          { reason, rssMb: round2(rssMb()), limitMb, evicted },
          '[RAM-GOV] Tier 1: memangkas cache sesi terlama (soft trim)',
        );
      }

      if (rssMb() >= limitMb * MEMORY_TIER2_RATIO) {
        const flushed = this.flushAllSessionCaches();
        runCompactGc(true);
        managerLogger.warn(
          { reason, rssMb: round2(rssMb()), limitMb, flushed },
          '[RAM-GOV] Tier 2: mengosongkan seluruh cache + GC agresif',
        );
      }

      if (reason === 'admission') {
        const currentRssMb = rssMb();
        if (currentRssMb >= limitMb - MEMORY_ADMISSION_HEADROOM_MB) {
          managerLogger.warn(
            { reason, rssMb: round2(currentRssMb), limitMb },
            '[RAM-GOV] Tier 3: menolak sesi baru karena batas RAM tercapai',
          );
          throw new EngineMemoryLimitError(currentRssMb, limitMb);
        }
        return;
      }

      // Tier 3 (periodic): hibernate longest-idle active sessions while over budget.
      while (rssMb() > limitMb) {
        let candidateId: string | null = null;
        let oldestActivity = Infinity;

        for (const [sessionId, runtime] of this.runtimes.entries()) {
          if (runtime.socket !== null && runtime.pendingSendCount === 0) {
            if (runtime.lastActivityAt < oldestActivity) {
              oldestActivity = runtime.lastActivityAt;
              candidateId = sessionId;
            }
          }
        }

        if (!candidateId) {
          break;
        }

        const currentRssMb = round2(rssMb());
        managerLogger.warn(
          { sessionId: candidateId, rssMb: currentRssMb, limitMb },
          '[RAM-GOV] Tier 3: menghibernasi sesi paling lama idle untuk menjaga batas RAM',
        );

        await this.stopRuntime(candidateId);
        const runtime = this.runtimes.get(candidateId);
        if (runtime) {
          runtime.status = 'DISCONNECTED';
        }

        try {
          const now = new Date();
          const db = getDb();
          const [updated] = await db
            .update(waSessions)
            .set({
              status: 'DISCONNECTED',
              lastDisconnectedAt: now,
              lastError: 'Hibernated by memory governor (RAM limit)',
              updatedAt: now,
            })
            .where(eq(waSessions.sessionId, candidateId))
            .returning();

          if (updated) {
            this.emitSessionEvent(updated, 'session.disconnected', {
              status: 'DISCONNECTED',
              reason: 'memory_governor_hibernation',
              rssMb: currentRssMb,
              limitMb,
            });
          }
        } catch (err) {
          managerLogger.warn(
            { sessionId: candidateId, err },
            'Failed to persist hibernated session state',
          );
        }

        runCompactGc(true);
      }
    } finally {
      if (reason === 'periodic') {
        this.isEnforcingMemory = false;
      }
    }
  }

  private enqueueSessionSend(sessionId: string, task: () => Promise<void>): void {
    const runtime = this.runtimes.get(sessionId);
    if (runtime) {
      runtime.pendingSendCount += 1;
    }

    const prev = this.sendQueues.get(sessionId) ?? Promise.resolve();
    const next = prev
      .catch(() => {})
      .then(async () => {
        try {
          await task();
        } catch (err) {
          managerLogger.error(
            { sessionId, err },
            'Background message send task failed',
          );
        }
        await sleep(randomIntBetween(400, 900));
      })
      .finally(() => {
        if (runtime) {
          runtime.pendingSendCount = Math.max(0, runtime.pendingSendCount - 1);
        }
        if (this.sendQueues.get(sessionId) === next) {
          this.sendQueues.delete(sessionId);
        }
      });
    this.sendQueues.set(sessionId, next);
  }

  private async simulateHumanPresence(
    sock: WASocket,
    sessionId: string,
    toJid: string,
    presenceType: 'composing' | 'recording',
    textLength: number,
    customDelayMs?: number,
  ): Promise<void> {
    const plan = buildHumanTypingPlan(textLength, customDelayMs);

    try {
      managerLogger.info(
        {
          sessionId,
          to: toJid,
          preReadPauseMs: plan.preReadPauseMs,
          bursts: plan.bursts.length,
        },
        '[TYPING] Membuka chat & jeda baca awal sebelum mengetik...',
      );
      await sock.sendPresenceUpdate('available', toJid);
      await sleep(plan.preReadPauseMs);

      for (let idx = 0; idx < plan.bursts.length; idx++) {
        const burst = plan.bursts[idx]!;
        managerLogger.info(
          {
            sessionId,
            to: toJid,
            step: `${idx + 1}/${plan.bursts.length}`,
            mode: presenceType,
            durationMs: burst.composingMs,
          },
          `[TYPING] Simulasi manusia: sedang ${presenceType === 'recording' ? 'merekam audio' : 'mengetik'}...`,
        );
        await sock.sendPresenceUpdate(presenceType, toJid);
        await sleep(burst.composingMs);
        managerLogger.info(
          {
            sessionId,
            to: toJid,
            step: `${idx + 1}/${plan.bursts.length}`,
            pauseMs: burst.pauseAfterMs,
          },
          idx === plan.bursts.length - 1
            ? '[TYPING] Simulasi manusia: berhenti mengetik, jeda sebentar sebelum klik kirim...'
            : '[TYPING] Simulasi manusia: diam/jeda sebentar di tengah mengetik...',
        );
        await sock.sendPresenceUpdate('paused', toJid);
        await sleep(burst.pauseAfterMs);
      }
    } catch (err) {
      managerLogger.debug(
        { sessionId, toJid, presenceType, err },
        'Failed to simulate human presence; continuing with message send',
      );
    }
  }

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
      const signalCache = env.WA_LOW_MEMORY_MODE
        ? new MeasuredSignalCacheStore({ max: 240, ttlMs: 90_000 })
        : new MeasuredSignalCacheStore({ max: 1000, ttlMs: 5 * 60 * 1000 });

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
        signalCache,
        msgRetryCounterCache: new CompactSocketCache(96, 10 * 60 * 1000),
        userDevicesCache: new CompactSocketCache(96, 3 * 60 * 1000),
        callOfferCache: new CompactSocketCache(24, 60 * 1000),
        credsBytes: 0,
        pendingSendCount: 0,
        welcomeMessage: null,
        startRssDeltaBytes: 0,
        lastActivityAt: Date.now(),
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

  private computeAllSessionMemoryMetrics(
    extraSessionIds: string[] = [],
  ): Map<string, SessionMemoryMetrics> {
    const ids = new Set<string>(this.runtimes.keys());
    for (const id of extraSessionIds) {
      ids.add(id);
    }

    const inputs: SessionMemoryInput[] = [];
    for (const sessionId of ids) {
      const runtime = this.runtimes.get(sessionId);
      const isActiveSocket = Boolean(runtime?.socket);
      const qrBytes = runtime
        ? ((runtime.qr?.length ?? 0) + (runtime.qrDataUrl?.length ?? 0)) * 2
        : 0;

      inputs.push({
        sessionId,
        isActiveSocket,
        cachedKeys: runtime
          ? runtime.signalCache.entryCount +
            runtime.msgRetryCounterCache.entryCount +
            runtime.userDevicesCache.entryCount +
            runtime.callOfferCache.entryCount
          : 0,
        signalCacheBytes: runtime
          ? runtime.signalCache.totalBytes +
            runtime.msgRetryCounterCache.totalBytes +
            runtime.userDevicesCache.totalBytes +
            runtime.callOfferCache.totalBytes
          : 0,
        credsBytes: runtime?.credsBytes ?? 0,
        qrBytes,
        queuedMessages: runtime?.pendingSendCount ?? 0,
        startRssDeltaBytes: runtime?.startRssDeltaBytes ?? 0,
      });
    }

    return computeSessionMemoryMap(inputs, process.memoryUsage().rss);
  }

  private toSessionSummary(
    row: SessionRow,
    memoryMap?: Map<string, SessionMemoryMetrics>,
  ): SessionSummary {
    const runtime = this.runtimes.get(row.sessionId);
    const memory =
      memoryMap?.get(row.sessionId) ??
      this.computeAllSessionMemoryMetrics([row.sessionId]).get(row.sessionId);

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
      expiresAt: row.expiresAt?.toISOString() ?? null,
      hasQr: Boolean(runtime?.qr),
      lastConnectedAt: row.lastConnectedAt?.toISOString() ?? null,
      lastDisconnectedAt: row.lastDisconnectedAt?.toISOString() ?? null,
      lastError: row.lastError ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      memory,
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
    if (sessionRow.status === 'EXPIRED') {
      throw new SessionExpiredError(sessionId);
    }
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
    const rssBefore = process.memoryUsage().rss;
    runtime.credsBytes = serializeBaileysData(state.creds).length * 2;

    runtime.lastActivityAt = Date.now();
    managerLogger.info(
      {
        sessionId,
        waVersion: version.join('.'),
        lowMemory: env.WA_LOW_MEMORY_MODE,
      },
      '[SESSION] Membuka koneksi socket WhatsApp...',
    );
    const sock = makeWASocket({
      version,
      logger: baileysLogger,
      auth: {
        creds: state.creds,
        keys: makeCacheableSignalKeyStore(
          state.keys,
          baileysLogger,
          runtime.signalCache,
        ),
      },
      msgRetryCounterCache: runtime.msgRetryCounterCache,
      userDevicesCache: runtime.userDevicesCache,
      callOfferCache: runtime.callOfferCache,
      browser: Browsers.ubuntu(env.WA_BROWSER_NAME),
      syncFullHistory: false,
      markOnlineOnConnect: false,
      // Preview link dengan gambar besar. Butuh `link-preview-js` dan `sharp`.
      generateHighQualityLinkPreview: true,
      ...(env.WA_LOW_MEMORY_MODE
        ? {
            shouldSyncHistoryMessage: () => false,
            shouldIgnoreJid: (jid: string) =>
              jid === 'status@broadcast' ||
              jid.endsWith('@broadcast') ||
              jid.endsWith('@newsletter'),
            recentMessageCache: { maxMessages: 16, ttlMs: 120_000 },
          }
        : {}),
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

    runtime.startRssDeltaBytes = Math.max(
      0,
      process.memoryUsage().rss - rssBefore,
    );
    runtime.socket = sock;
    runtime.status = 'INITIALIZING';

    sock.ev.on('creds.update', () => {
      if (runtime.generation !== generation) return;
      runtime.credsBytes = serializeBaileysData(state.creds).length * 2;

      if (
        (runtime.status === 'QR_READY' ||
          runtime.status === 'PAIRING_CODE_READY') &&
        Boolean(state.creds.me || state.creds.account || state.creds.registered)
      ) {
        runtime.qr = null;
        runtime.qrDataUrl = null;
        runtime.qrUpdatedAt = null;
        runtime.pairingCode = null;
        runtime.status = 'CONNECTING';

        managerLogger.info(
          { sessionId },
          '[CONNECTING] Scan/Pairing terdeteksi! Sedang sinkronisasi perangkat, mohon tunggu...',
        );

        void (async () => {
          const now = new Date();
          await db
            .update(waSessions)
            .set({ status: 'CONNECTING', updatedAt: now })
            .where(eq(waSessions.sessionId, sessionId));

          const latest = await this.fetchSessionRow(sessionId);
          if (latest) {
            this.emitSessionEvent(latest, 'session.connecting', {
              status: 'CONNECTING',
              reason: 'qr_scanned_syncing',
            });
          }
        })().catch((err) => {
          managerLogger.warn(
            { sessionId, err },
            'Failed to transition session to CONNECTING after creds update',
          );
        });
      }

      if (
        Array.isArray(state.creds.processedHistoryMessages) &&
        state.creds.processedHistoryMessages.length > 15
      ) {
        state.creds.processedHistoryMessages =
          state.creds.processedHistoryMessages.slice(-15);
      }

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
    runtime.lastActivityAt = Date.now();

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

      managerLogger.info(
        { sessionId },
        '[QR] QR Code baru siap dipindai dari aplikasi WhatsApp',
      );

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

      managerLogger.info(
        { sessionId },
        '[CONNECTING] Sedang menyambungkan ke server WhatsApp...',
      );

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

      managerLogger.info(
        { sessionId, phoneNumber, pushName, jid },
        '[CONNECTED] Sesi WhatsApp AKTIF & siap mengirim/menerima pesan!',
      );

      this.emitSessionEvent(updatedSession ?? latestSession, 'session.connected', {
        status: 'CONNECTED',
        jid,
        phoneNumber,
        pushName,
        connectedAt: now.toISOString(),
      });

      const welcomeMessage = runtime.welcomeMessage;
      if (welcomeMessage && phoneNumber) {
        runtime.welcomeMessage = null;
        void this.sendText(sessionId, {
          to: phoneNumber,
          text: welcomeMessage,
          async: false,
        }).catch((err) => {
          managerLogger.warn(
            { sessionId, err },
            '[SESSION] Gagal mengirim notifikasi ke nomor sendiri',
          );
        });
      }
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

        managerLogger.warn(
          { sessionId, statusCode },
          '[LOGGED-OUT] Perangkat logout dari WhatsApp — kredensial sesi dibersihkan',
        );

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

      if (statusCode === DisconnectReason.restartRequired) {
        runtime.status = 'CONNECTING';
        await db
          .update(waSessions)
          .set({
            status: 'CONNECTING',
            lastDisconnectedAt: now,
            lastError: errorMessage,
            updatedAt: now,
          })
          .where(eq(waSessions.sessionId, sessionId));

        managerLogger.info(
          { sessionId, delayMs: RESTART_REQUIRED_DELAY_MS },
          '[CONNECTING] Pairing diterima (515), menyambung ulang socket dalam 500ms...',
        );

        this.emitSessionEvent(latestSession, 'session.connecting', {
          status: 'CONNECTING',
          reason: 'restart_required_after_scan',
          statusCode,
          reconnecting: true,
          reconnectDelayMs: RESTART_REQUIRED_DELAY_MS,
        });

        this.scheduleReconnect(sessionId, runtime, RESTART_REQUIRED_DELAY_MS);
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

      if (
        latestSession.autoReconnect &&
        runtime.reconnectAttempts < MAX_RECONNECT_ATTEMPTS
      ) {
        reconnecting = true;
        const attempt = runtime.reconnectAttempts;
        runtime.reconnectAttempts += 1;
        reconnectDelayMs = Math.min(MAX_RECONNECT_DELAY_MS, 1000 * 2 ** attempt);
        this.scheduleReconnect(sessionId, runtime, reconnectDelayMs);
      } else if (latestSession.autoReconnect) {
        managerLogger.error(
          { sessionId, statusCode, attempts: runtime.reconnectAttempts },
          '[DISCONNECTED] Batas percobaan reconnect tercapai; auto-reconnect dihentikan',
        );
      }

      managerLogger.warn(
        {
          sessionId,
          statusCode,
          reconnecting,
          reconnectDelayMs,
          error: errorMessage,
        },
        '[DISCONNECTED] Koneksi WhatsApp terputus',
      );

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

    const runtime = this.runtimes.get(sessionId);
    if (runtime) {
      runtime.lastActivityAt = Date.now();
    }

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
        managerLogger.info(
          {
            sessionId,
            from: extractPhoneFromJid(participantJid ?? remoteJid) ?? remoteJid,
            pushName: msg.pushName ?? undefined,
            type: extracted.messageType,
            preview: previewText(extracted.textContent),
            messageId: waMessageId,
          },
          '[MSG-IN] Pesan WhatsApp baru diterima!',
        );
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

      managerLogger.info(
        {
          sessionId,
          messageId: waMessageId,
          to: remoteJid,
          status: mappedStatus,
          externalRef: externalRef ?? undefined,
        },
        `[MSG-STATUS] Status pesan diperbarui -> ${mappedStatus}`,
      );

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
    runtime.signalCache.flushAll();
    runtime.msgRetryCounterCache.flushAll();
    runtime.userDevicesCache.flushAll();
    runtime.callOfferCache.flushAll();
    runtime.startRssDeltaBytes = 0;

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
    await this.expireDueSessions();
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
            ne(waSessions.status, 'EXPIRED'),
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
    if (this.memoryGovernorTimer) {
      clearInterval(this.memoryGovernorTimer);
      this.memoryGovernorTimer = null;
    }
    if (this.expiryTimer) {
      clearInterval(this.expiryTimer);
      this.expiryTimer = null;
    }

    const sessionIds = Array.from(this.runtimes.keys());
    managerLogger.info(
      { count: sessionIds.length },
      'Shutting down all active WhatsApp sessions',
    );

    await Promise.allSettled(sessionIds.map((id) => this.stopRuntime(id)));
  }

  async createSession(input: CreateSessionInput): Promise<SessionSummary> {
    await this.enforceMemoryBudget('admission');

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
        expiresAt: resolveSessionExpiresAt(input.expiresIn),
        status: 'INITIALIZING',
      })
      .returning();

    if (!created) {
      throw new Error(`Failed to create session "${input.sessionId}".`);
    }

    this.getOrCreateRuntime(created.sessionId, 'INITIALIZING').welcomeMessage =
      input.welcomeMessage ?? null;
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

    const memoryMap = this.computeAllSessionMemoryMetrics(
      rows.map((row) => row.sessionId),
    );
    return rows.map((row) => this.toSessionSummary(row, memoryMap));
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

    managerLogger.info(
      { sessionId, phoneNumber: normalizedPhone, pairingCode },
      '[PAIRING] Kode pairing 8 digit siap dimasukkan di HP',
    );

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

  // Sweep berkala: sesi yang melewati expiresAt diputus socketnya dan ditandai EXPIRED.
  // Auth tetap disimpan (tidak logout), jadi perangkat tetap tertaut di HP.
  async expireDueSessions(): Promise<number> {
    let due: { sessionId: string }[] = [];
    try {
      due = await getDb()
        .select({ sessionId: waSessions.sessionId })
        .from(waSessions)
        .where(
          and(
            isNotNull(waSessions.expiresAt),
            lte(waSessions.expiresAt, new Date()),
            ne(waSessions.status, 'EXPIRED'),
          ),
        );
    } catch (err) {
      managerLogger.warn({ err }, 'Unable to check session expiry (DB may be unavailable)');
      return 0;
    }

    for (const { sessionId } of due) {
      try {
        await this.expireSession(sessionId);
      } catch (err) {
        managerLogger.warn({ sessionId, err }, 'Failed to expire session');
      }
    }
    return due.length;
  }

  private async expireSession(sessionId: string): Promise<void> {
    await this.stopRuntime(sessionId);
    this.getOrCreateRuntime(sessionId).status = 'EXPIRED';

    const now = new Date();
    const [updated] = await getDb()
      .update(waSessions)
      .set({
        status: 'EXPIRED',
        lastDisconnectedAt: now,
        lastError: 'Session expired (expiresAt reached)',
        updatedAt: now,
      })
      .where(eq(waSessions.sessionId, sessionId))
      .returning();

    if (updated) {
      this.emitSessionEvent(updated, 'session.disconnected', {
        status: 'EXPIRED',
        reason: 'session_expired',
      });
    }
    managerLogger.info(
      { sessionId },
      'Session expired: socket stopped, auth kept (restart is blocked)',
    );
  }

  async restartSession(sessionId: string): Promise<SessionSummary> {
    await this.requireSessionRow(sessionId);
    await this.enforceMemoryBudget('admission');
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

  private async finalizeQueuedMessageSent(params: {
    rowId: string;
    sessionId: string;
    queueMessageId: string;
    realMessageId: string;
    remoteJid: string;
    textContent: string | null;
    mediaMeta: Record<string, unknown> | null;
    rawMessage: string | null;
    externalRef: string | null;
    messageTimestamp: Date;
  }): Promise<void> {
    const db = getDb();
    const now = new Date();

    try {
      await db
        .update(waMessages)
        .set({
          waMessageId: params.realMessageId,
          remoteJid: params.remoteJid,
          rawMessage: params.rawMessage,
          status: 'SENT',
          messageTimestamp: params.messageTimestamp,
          updatedAt: now,
        })
        .where(eq(waMessages.id, params.rowId));
    } catch {
      // Unique conflict likely occurred because messages.upsert already persisted realMessageId.
      try {
        await db.delete(waMessages).where(eq(waMessages.id, params.rowId));
        await db
          .update(waMessages)
          .set({
            externalRef: params.externalRef,
            textContent: params.textContent,
            mediaMeta: params.mediaMeta,
            rawMessage: params.rawMessage,
            status: 'SENT',
            updatedAt: now,
          })
          .where(
            and(
              eq(waMessages.sessionId, params.sessionId),
              eq(waMessages.remoteJid, params.remoteJid),
              eq(waMessages.waMessageId, params.realMessageId),
              eq(waMessages.fromMe, true),
            ),
          );
      } catch (reconcileErr) {
        managerLogger.warn(
          {
            sessionId: params.sessionId,
            queueMessageId: params.queueMessageId,
            realMessageId: params.realMessageId,
            err: reconcileErr,
          },
          'Failed to reconcile queued message after unique conflict',
        );
      }
    }
  }

  async sendText(
    sessionId: string,
    input: SendTextInput,
  ): Promise<SendMessageResult> {
    const sessionRow = await this.requireSessionRow(sessionId);
    const sock = this.requireConnectedSocket(sessionId);
    const runtime = this.runtimes.get(sessionId);
    if (runtime) runtime.lastActivityAt = Date.now();
    const toJid = toUserJid(input.to);
    const isAsync = input.async !== false;

    if (isAsync) {
      const queueMessageId = `q_${randomUUID()}`;
      const now = new Date();
      const db = getDb();

      const [inserted] = await db
        .insert(waMessages)
        .values({
          sessionId,
          waMessageId: queueMessageId,
          remoteJid: toJid,
          fromMe: true,
          direction: 'outbound',
          messageType: 'text',
          textContent: input.text,
          status: 'QUEUED',
          externalRef: input.externalRef ?? null,
          messageTimestamp: now,
          createdAt: now,
          updatedAt: now,
        })
        .returning({ id: waMessages.id });

      const rowId = inserted.id;

      this.enqueueSessionSend(sessionId, async () => {
        try {
          await db
            .update(waMessages)
            .set({ status: 'SENDING', updatedAt: new Date() })
            .where(eq(waMessages.id, rowId));

          managerLogger.info(
            {
              sessionId,
              queueId: queueMessageId,
              to: toJid,
              type: 'text',
              preview: previewText(input.text),
            },
            '[MSG-PROCESS] Memulai proses pengiriman pesan dari antrean...',
          );

          const activeSock = this.requireConnectedSocket(sessionId);

          if (
            input.simulateTyping !== false ||
            (input.typingDelayMs !== undefined && input.typingDelayMs > 0)
          ) {
            await this.simulateHumanPresence(
              activeSock,
              sessionId,
              toJid,
              'composing',
              input.text.length,
              input.typingDelayMs,
            );
          }

          const quoted = input.quotedMessageId
            ? await this.loadQuotedMessage(
                sessionId,
                toJid,
                input.quotedMessageId,
              )
            : undefined;

          const sent = await activeSock.sendMessage(
            toJid,
            { text: input.text },
            quoted ? { quoted } : undefined,
          );

          const realMessageId = sent?.key?.id ?? queueMessageId;
          const remoteJid = sent?.key?.remoteJid ?? toJid;
          const rawMessage = sent?.message
            ? serializeBaileysData(sent.message)
            : null;
          const messageTimestamp =
            toTimestampDate(sent?.messageTimestamp) ?? new Date();

          await this.finalizeQueuedMessageSent({
            rowId,
            sessionId,
            queueMessageId,
            realMessageId,
            remoteJid,
            textContent: input.text,
            mediaMeta: null,
            rawMessage,
            externalRef: input.externalRef ?? null,
            messageTimestamp,
          });

          managerLogger.info(
            {
              sessionId,
              messageId: realMessageId,
              to: remoteJid,
              type: 'text',
              preview: previewText(input.text),
              externalRef: input.externalRef ?? undefined,
            },
            '[MSG-SENT] Pesan berhasil dikirim ke WhatsApp!',
          );

          this.emitSessionEvent(sessionRow, 'message.sent', {
            messageId: realMessageId,
            queueId: queueMessageId,
            toJid: remoteJid,
            type: 'text',
            text: input.text,
            externalRef: input.externalRef ?? null,
            status: 'SENT',
          });
        } catch (err) {
          managerLogger.error(
            {
              sessionId,
              queueId: queueMessageId,
              to: toJid,
              preview: previewText(input.text),
              err,
            },
            '[MSG-ERROR] Gagal mengirim pesan di background!',
          );
          const errorMessage = err instanceof Error ? err.message : String(err);
          await db
            .update(waMessages)
            .set({
              status: 'FAILED',
              errorMessage,
              updatedAt: new Date(),
            })
            .where(eq(waMessages.id, rowId))
            .catch(() => {});

          this.emitSessionEvent(sessionRow, 'message.status', {
            messageId: queueMessageId,
            remoteJid: toJid,
            fromMe: true,
            status: 'FAILED',
            error: errorMessage,
            externalRef: input.externalRef ?? null,
          });
        }
      });

      managerLogger.info(
        {
          sessionId,
          queueId: queueMessageId,
          to: toJid,
          type: 'text',
          preview: previewText(input.text),
          pendingQueue: runtime?.pendingSendCount,
          externalRef: input.externalRef ?? undefined,
        },
        '[MSG-QUEUE] Pesan masuk antrean background',
      );

      return {
        messageId: queueMessageId,
        toJid,
        status: 'QUEUED',
        queued: true,
        ...(input.externalRef ? { externalRef: input.externalRef } : {}),
      };
    }

    if (
      input.simulateTyping === true ||
      (input.typingDelayMs !== undefined && input.typingDelayMs > 0)
    ) {
      await this.simulateHumanPresence(
        sock,
        sessionId,
        toJid,
        'composing',
        input.text.length,
        input.typingDelayMs,
      );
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

    managerLogger.info(
      {
        sessionId,
        messageId,
        to: sent?.key?.remoteJid ?? toJid,
        type: 'text',
        preview: previewText(input.text),
        externalRef: input.externalRef ?? undefined,
      },
      '[MSG-SENT] Pesan berhasil dikirim ke WhatsApp!',
    );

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
      queued: false,
      ...(input.externalRef ? { externalRef: input.externalRef } : {}),
    };
  }

  async sendMedia(
    sessionId: string,
    input: SendMediaInput,
  ): Promise<SendMediaResult> {
    const sessionRow = await this.requireSessionRow(sessionId);
    const sock = this.requireConnectedSocket(sessionId);
    const runtime = this.runtimes.get(sessionId);
    if (runtime) runtime.lastActivityAt = Date.now();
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

    const mediaMeta: Record<string, unknown> = {
      type: input.type,
      mimeType: input.mimeType ?? null,
      fileName: input.fileName ?? null,
      mediaUrl: input.mediaUrl ?? null,
      ptt: input.ptt ?? false,
    };
    const presenceType: 'composing' | 'recording' =
      input.type === 'audio' && input.ptt ? 'recording' : 'composing';
    const textLength = (input.caption ?? input.fileName ?? '').length || 20;
    const isAsync = input.async !== false;

    if (isAsync) {
      const queueMessageId = `q_${randomUUID()}`;
      const now = new Date();
      const db = getDb();

      const [inserted] = await db
        .insert(waMessages)
        .values({
          sessionId,
          waMessageId: queueMessageId,
          remoteJid: toJid,
          fromMe: true,
          direction: 'outbound',
          messageType: input.type,
          textContent: input.caption ?? null,
          mediaMeta,
          status: 'QUEUED',
          externalRef: input.externalRef ?? null,
          messageTimestamp: now,
          createdAt: now,
          updatedAt: now,
        })
        .returning({ id: waMessages.id });

      const rowId = inserted.id;

      this.enqueueSessionSend(sessionId, async () => {
        try {
          await db
            .update(waMessages)
            .set({ status: 'SENDING', updatedAt: new Date() })
            .where(eq(waMessages.id, rowId));

          managerLogger.info(
            {
              sessionId,
              queueId: queueMessageId,
              to: toJid,
              type: input.type,
              preview: previewText(input.caption),
            },
            '[MSG-PROCESS] Memulai proses pengiriman pesan dari antrean...',
          );

          const activeSock = this.requireConnectedSocket(sessionId);

          if (input.simulateTyping !== false) {
            await this.simulateHumanPresence(
              activeSock,
              sessionId,
              toJid,
              presenceType,
              textLength,
            );
          }

          const sent = await activeSock.sendMessage(toJid, content);
          const realMessageId = sent?.key?.id ?? queueMessageId;
          const remoteJid = sent?.key?.remoteJid ?? toJid;
          const rawMessage = sent?.message
            ? serializeBaileysData(sent.message)
            : null;
          const messageTimestamp =
            toTimestampDate(sent?.messageTimestamp) ?? new Date();

          await this.finalizeQueuedMessageSent({
            rowId,
            sessionId,
            queueMessageId,
            realMessageId,
            remoteJid,
            textContent: input.caption ?? null,
            mediaMeta,
            rawMessage,
            externalRef: input.externalRef ?? null,
            messageTimestamp,
          });

          managerLogger.info(
            {
              sessionId,
              messageId: realMessageId,
              to: remoteJid,
              type: input.type,
              preview: previewText(input.caption),
              externalRef: input.externalRef ?? undefined,
            },
            '[MSG-SENT] Pesan berhasil dikirim ke WhatsApp!',
          );

          this.emitSessionEvent(sessionRow, 'message.sent', {
            messageId: realMessageId,
            queueId: queueMessageId,
            toJid: remoteJid,
            type: input.type,
            caption: input.caption ?? null,
            mediaMeta,
            externalRef: input.externalRef ?? null,
            status: 'SENT',
          });
        } catch (err) {
          managerLogger.error(
            {
              sessionId,
              queueId: queueMessageId,
              to: toJid,
              preview: previewText(input.caption),
              err,
            },
            '[MSG-ERROR] Gagal mengirim pesan di background!',
          );
          const errorMessage = err instanceof Error ? err.message : String(err);
          await db
            .update(waMessages)
            .set({
              status: 'FAILED',
              errorMessage,
              updatedAt: new Date(),
            })
            .where(eq(waMessages.id, rowId))
            .catch(() => {});

          this.emitSessionEvent(sessionRow, 'message.status', {
            messageId: queueMessageId,
            remoteJid: toJid,
            fromMe: true,
            status: 'FAILED',
            error: errorMessage,
            externalRef: input.externalRef ?? null,
          });
        }
      });

      managerLogger.info(
        {
          sessionId,
          queueId: queueMessageId,
          to: toJid,
          type: input.type,
          preview: previewText(input.caption),
          pendingQueue: runtime?.pendingSendCount,
          externalRef: input.externalRef ?? undefined,
        },
        '[MSG-QUEUE] Pesan masuk antrean background',
      );

      return {
        messageId: queueMessageId,
        toJid,
        status: 'QUEUED',
        queued: true,
        type: input.type,
        ...(input.externalRef ? { externalRef: input.externalRef } : {}),
      };
    }

    if (input.simulateTyping === true) {
      await this.simulateHumanPresence(
        sock,
        sessionId,
        toJid,
        presenceType,
        textLength,
      );
    }

    const sent = await sock.sendMessage(toJid, content);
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

    managerLogger.info(
      {
        sessionId,
        messageId,
        to: sent?.key?.remoteJid ?? toJid,
        type: input.type,
        preview: previewText(input.caption),
        externalRef: input.externalRef ?? undefined,
      },
      '[MSG-SENT] Pesan berhasil dikirim ke WhatsApp!',
    );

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
      queued: false,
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
      managerLogger.info(
        { sessionId, batchId, total: items.length },
        `[BULK] Memulai antrean bulk (${items.length} pesan)...`,
      );

      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (!item) continue;

        if (i > 0) {
          await sleep(randomIntBetween(minDelayMs, maxDelayMs));
        }

        managerLogger.info(
          { sessionId, batchId, index: i + 1, total: items.length, to: item.to },
          `[BULK] Mengirim item ${i + 1}/${items.length} ke ${item.to}...`,
        );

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
              async: false,
            });
          } else if (item.text) {
            await this.sendText(sessionId, {
              to: item.to,
              text: item.text,
              externalRef: item.externalRef,
              typingDelayMs: item.typingDelayMs,
              async: false,
            });
          } else {
            managerLogger.warn(
              { sessionId, batchId, index: i, to: item.to },
              '[BULK] Melewati item bulk tanpa teks maupun media',
            );
          }
        } catch (err) {
          managerLogger.error(
            { sessionId, batchId, index: i, to: item.to, err },
            '[BULK] Gagal mengirim item bulk',
          );
        }
      }

      managerLogger.info(
        { sessionId, batchId, total: items.length },
        `[BULK] Selesai memproses batch ${batchId}!`,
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
