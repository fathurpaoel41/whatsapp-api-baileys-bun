import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';

const DEFAULT_WEBHOOK_EVENTS: string[] = [
  'session.connected',
  'session.disconnected',
  'session.logged_out',
  'message.received',
  'message.status',
];

export const waApiKeys = pgTable('wa_api_keys', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: varchar('name', { length: 100 }).notNull(),
  owner: varchar('owner', { length: 150 }),
  description: text('description'),
  tenantScope: varchar('tenant_scope', { length: 100 }),
  keyHash: varchar('key_hash', { length: 128 }).notNull().unique(),
  keyPrefix: varchar('key_prefix', { length: 16 }).notNull(),
  isActive: boolean('is_active').notNull().default(true),
  lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const waSessions = pgTable(
  'wa_sessions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    sessionId: varchar('session_id', { length: 100 }).notNull().unique(),
    label: varchar('label', { length: 150 }),
    tenantId: varchar('tenant_id', { length: 100 }),
    phoneNumber: varchar('phone_number', { length: 30 }),
    jid: varchar('jid', { length: 100 }),
    pushName: varchar('push_name', { length: 150 }),
    status: varchar('status', { length: 30 }).notNull().default('DISCONNECTED'),
    authMethod: varchar('auth_method', { length: 20 }).notNull().default('qr'),
    authCreds: text('auth_creds'),
    webhookUrl: text('webhook_url'),
    webhookSecret: varchar('webhook_secret', { length: 255 }),
    webhookEvents: jsonb('webhook_events')
      .$type<string[]>()
      .notNull()
      .default(DEFAULT_WEBHOOK_EVENTS),
    autoReconnect: boolean('auto_reconnect').notNull().default(true),
    metadata: jsonb('metadata').$type<Record<string, unknown>>(),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    lastConnectedAt: timestamp('last_connected_at', { withTimezone: true }),
    lastDisconnectedAt: timestamp('last_disconnected_at', { withTimezone: true }),
    lastError: text('last_error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_wa_sessions_tenant_id').on(table.tenantId),
    index('idx_wa_sessions_status').on(table.status),
  ],
);

export const waAuthKeys = pgTable(
  'wa_auth_keys',
  {
    sessionId: varchar('session_id', { length: 100 })
      .notNull()
      .references(() => waSessions.sessionId, { onDelete: 'cascade' }),
    keyType: varchar('key_type', { length: 64 }).notNull(),
    keyId: varchar('key_id', { length: 255 }).notNull(),
    keyData: text('key_data').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({
      name: 'pk_wa_auth_keys',
      columns: [table.sessionId, table.keyType, table.keyId],
    }),
    index('idx_wa_auth_keys_session_type').on(table.sessionId, table.keyType),
  ],
);

export const waMessages = pgTable(
  'wa_messages',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    sessionId: varchar('session_id', { length: 100 })
      .notNull()
      .references(() => waSessions.sessionId, { onDelete: 'cascade' }),
    waMessageId: varchar('wa_message_id', { length: 128 }).notNull(),
    remoteJid: varchar('remote_jid', { length: 128 }).notNull(),
    participantJid: varchar('participant_jid', { length: 128 }),
    fromMe: boolean('from_me').notNull(),
    direction: varchar('direction', { length: 10 }).notNull(),
    messageType: varchar('message_type', { length: 40 }).notNull(),
    textContent: text('text_content'),
    mediaMeta: jsonb('media_meta').$type<Record<string, unknown>>(),
    rawMessage: text('raw_message'),
    status: varchar('status', { length: 30 }).notNull().default('PENDING'),
    errorMessage: text('error_message'),
    externalRef: varchar('external_ref', { length: 128 }),
    messageTimestamp: timestamp('message_timestamp', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('uq_wa_messages_session_jid_id_from').on(
      table.sessionId,
      table.remoteJid,
      table.waMessageId,
      table.fromMe,
    ),
    index('idx_wa_messages_session_created').on(table.sessionId, table.createdAt),
    index('idx_wa_messages_external_ref').on(table.externalRef),
  ],
);

export const waWebhookDeliveries = pgTable(
  'wa_webhook_deliveries',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    sessionId: varchar('session_id', { length: 100 })
      .notNull()
      .references(() => waSessions.sessionId, { onDelete: 'cascade' }),
    eventName: varchar('event_name', { length: 64 }).notNull(),
    targetUrl: text('target_url').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    responseStatus: integer('response_status'),
    responseBody: text('response_body'),
    attempts: integer('attempts').notNull().default(0),
    status: varchar('status', { length: 20 }).notNull().default('PENDING'),
    nextRetryAt: timestamp('next_retry_at', { withTimezone: true }),
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_wa_webhook_deliveries_session_created').on(table.sessionId, table.createdAt),
    index('idx_wa_webhook_deliveries_status_retry').on(table.status, table.nextRetryAt),
  ],
);
