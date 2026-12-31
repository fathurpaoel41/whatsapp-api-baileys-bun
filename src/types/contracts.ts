import type { SessionExpiryOption } from '../utils/session-expiry.ts';

export type SessionStatus =
  | 'INITIALIZING'
  | 'QR_READY'
  | 'PAIRING_CODE_READY'
  | 'CONNECTING'
  | 'CONNECTED'
  | 'DISCONNECTED'
  | 'LOGGED_OUT'
  | 'EXPIRED';

export type AuthMethod = 'qr' | 'pairing_code';

export type WebhookEventName =
  | 'session.qr'
  | 'session.pairing_code'
  | 'session.connecting'
  | 'session.connected'
  | 'session.disconnected'
  | 'session.logged_out'
  | 'message.received'
  | 'message.sent'
  | 'message.status';

export const DEFAULT_WEBHOOK_EVENTS: WebhookEventName[] = [
  'session.connected',
  'session.disconnected',
  'session.logged_out',
  'message.received',
  'message.status',
];

export type MediaMessageType = 'image' | 'document' | 'video' | 'audio';

export interface SessionMemoryMetrics {
  isActiveSocket: boolean;
  ramMb: number;
  stateKb: number;
  cachedKeys: number;
  queuedMessages: number;
  percentOfProcessRss: number;
}

export interface SessionSummary {
  id: string;
  sessionId: string;
  label: string | null;
  tenantId: string | null;
  phoneNumber: string | null;
  jid: string | null;
  pushName: string | null;
  status: SessionStatus;
  authMethod: AuthMethod;
  webhookUrl: string | null;
  webhookEvents: string[];
  autoReconnect: boolean;
  metadata: Record<string, unknown> | null;
  expiresAt: string | null;
  hasQr: boolean;
  lastConnectedAt: string | null;
  lastDisconnectedAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
  memory?: SessionMemoryMetrics;
}

export interface CreateSessionInput {
  sessionId: string;
  label?: string;
  tenantId?: string;
  authMethod?: AuthMethod;
  phoneNumber?: string;
  webhookUrl?: string | null;
  webhookSecret?: string | null;
  webhookEvents?: WebhookEventName[];
  autoReconnect?: boolean;
  metadata?: Record<string, unknown> | null;
  expiresIn?: SessionExpiryOption;
  /** Dikirim sekali ke nomor sesi itu sendiri saat pertama kali tersambung. */
  welcomeMessage?: string;
}

export interface UpdateWebhookInput {
  webhookUrl: string | null;
  webhookSecret?: string | null;
  webhookEvents?: WebhookEventName[];
}

export interface SendTextInput {
  to: string;
  text: string;
  externalRef?: string;
  typingDelayMs?: number;
  quotedMessageId?: string;
  async?: boolean;
  simulateTyping?: boolean;
}

export interface SendMediaInput {
  to: string;
  type: MediaMessageType;
  mediaUrl?: string;
  mediaBase64?: string;
  mimeType?: string;
  fileName?: string;
  caption?: string;
  externalRef?: string;
  ptt?: boolean;
  async?: boolean;
  simulateTyping?: boolean;
}

export interface BulkMessageItem {
  to: string;
  text?: string;
  type?: MediaMessageType;
  mediaUrl?: string;
  mediaBase64?: string;
  mimeType?: string;
  fileName?: string;
  caption?: string;
  externalRef?: string;
  typingDelayMs?: number;
}

export interface SendBulkInput {
  messages: BulkMessageItem[];
  minDelayMs?: number;
  maxDelayMs?: number;
}

export interface CheckContactsInput {
  phones: string[];
}

export interface MessageFilterInput {
  limit?: number;
  offset?: number;
  externalRef?: string;
  direction?: 'inbound' | 'outbound';
}

export interface QrResult {
  sessionId: string;
  status: SessionStatus;
  qr: string | null;
  qrDataUrl: string | null;
  updatedAt: string | null;
}

export interface PairingCodeResult {
  sessionId: string;
  phoneNumber: string;
  pairingCode: string;
}

export interface SendMessageResult {
  messageId: string;
  toJid: string;
  status: string;
  externalRef?: string;
  queued?: boolean;
}

export interface SendMediaResult extends SendMessageResult {
  type: string;
}

export interface SendBulkResult {
  batchId: string;
  total: number;
  queued: boolean;
}

export interface ContactCheckResult {
  input: string;
  jid: string;
  exists: boolean;
}

export interface CompactMemoryResult {
  beforeRssMb: number;
  afterRssMb: number;
  freedMb: number;
  flushedCaches: number;
  maxEngineRamMb: number;
}

export interface SessionStreamEvent {
  event: WebhookEventName;
  sessionId: string;
  timestamp: string;
  data: Record<string, unknown>;
}

export interface ISessionManager {
  restoreSessionsOnBoot(): Promise<void>;
  shutdownAll(): Promise<void>;
  createSession(input: CreateSessionInput): Promise<SessionSummary>;
  listSessions(filter?: { tenantId?: string; status?: SessionStatus }): Promise<SessionSummary[]>;
  getSession(sessionId: string): Promise<SessionSummary | null>;
  getQr(sessionId: string): Promise<QrResult>;
  requestPairingCode(sessionId: string, phoneNumber: string): Promise<PairingCodeResult>;
  restartSession(sessionId: string): Promise<SessionSummary>;
  disconnectSession(sessionId: string): Promise<SessionSummary>;
  logoutSession(sessionId: string): Promise<void>;
  deleteSession(sessionId: string): Promise<void>;
  updateWebhook(sessionId: string, input: UpdateWebhookInput): Promise<SessionSummary>;
  sendText(sessionId: string, input: SendTextInput): Promise<SendMessageResult>;
  sendMedia(sessionId: string, input: SendMediaInput): Promise<SendMediaResult>;
  sendBulk(sessionId: string, input: SendBulkInput): Promise<SendBulkResult>;
  listMessages(
    sessionId: string,
    filter?: MessageFilterInput,
  ): Promise<{ items: unknown[]; limit: number; offset: number }>;
  checkContacts(sessionId: string, phones: string[]): Promise<ContactCheckResult[]>;
  subscribeEvents(sessionId: string, listener: (ev: SessionStreamEvent) => void): () => void;
  getActiveCount(): number;
  compactMemoryNow?(): CompactMemoryResult;
}
