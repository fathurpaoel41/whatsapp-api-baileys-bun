import { SESSION_EXPIRY_OPTIONS } from '../utils/session-expiry.ts';
const sessionIdParam = {
  name: 'sessionId',
  in: 'path',
  required: true,
  schema: {
    type: 'string',
    pattern: '^[a-zA-Z0-9_-]{3,100}$',
  },
  description: 'Unique session identifier (3-100 alphanumeric, underscore, or hyphen characters).',
};

const apiSecurity = [{ ApiKeyAuth: [] }, { BearerAuth: [] }];

const errorResponse = (description: string) => ({
  description,
  content: {
    'application/json': {
      schema: { $ref: '#/components/schemas/ErrorResponse' },
    },
  },
});

export const openApiSpec: Record<string, unknown> = {
  openapi: '3.1.0',
  info: {
    title: 'WhatsApp Baileys Multi-Session API',
    version: '1.0.0',
    description:
      'Standalone multi-session WhatsApp HTTP, SSE & Webhook API built with Bun JS, Baileys v7, Hono v4, and PostgreSQL (Drizzle ORM). Interactive Swagger UI documentation is available at `/docs` (alias `/swagger`), and the built-in Web Dashboard & real-time monitoring UI is at `/dashboard`.',
  },
  servers: [
    {
      url: '/',
      description: 'Current server',
    },
  ],
  tags: [
    { name: 'Health', description: 'Service and database health checks' },
    {
      name: 'Dashboard & Monitoring',
      description: 'Ringkasan sesi, metrik pesan, grafik trafik multi-sesi, dan penggunaan RAM real-time.',
    },
    { name: 'API Keys', description: 'Manage database-backed API keys (Master Key only)' },
    { name: 'Sessions', description: 'Create, link, monitor, and manage WhatsApp sessions' },
    { name: 'Messages', description: 'Send text, media, and bulk messages and list message logs' },
    { name: 'Contacts', description: 'Verify WhatsApp phone numbers' },
  ],
  components: {
    securitySchemes: {
      ApiKeyAuth: {
        type: 'apiKey',
        in: 'header',
        name: 'X-Api-Key',
        description: 'Master API key or database-issued API key (`wapi_live_...`).',
      },
      BearerAuth: {
        type: 'http',
        scheme: 'bearer',
        description: 'Pass your Master API key or database-issued API key as a Bearer token.',
      },
    },
    schemas: {
      ErrorResponse: {
        type: 'object',
        required: ['success', 'error'],
        properties: {
          success: { type: 'boolean', const: false },
          error: {
            type: 'object',
            required: ['code', 'message'],
            properties: {
              code: { type: 'string', example: 'VALIDATION_ERROR' },
              message: { type: 'string', example: 'Invalid request body' },
              details: { type: 'object', additionalProperties: true },
            },
          },
        },
      },
      SessionStatus: {
        type: 'string',
        enum: [
          'INITIALIZING',
          'QR_READY',
          'PAIRING_CODE_READY',
          'CONNECTING',
          'CONNECTED',
          'DISCONNECTED',
          'LOGGED_OUT',
          'EXPIRED',
        ],
      },
      AuthMethod: {
        type: 'string',
        enum: ['qr', 'pairing_code'],
      },
      WebhookEventName: {
        type: 'string',
        enum: [
          'session.qr',
          'session.pairing_code',
          'session.connecting',
          'session.connected',
          'session.disconnected',
          'session.logged_out',
          'message.received',
          'message.sent',
          'message.status',
        ],
      },
      MediaMessageType: {
        type: 'string',
        enum: ['image', 'document', 'video', 'audio'],
      },
      HealthData: {
        type: 'object',
        required: ['status', 'runtime', 'version', 'db', 'activeSessions', 'timestamp'],
        properties: {
          status: { type: 'string', enum: ['ok', 'degraded'] },
          runtime: { type: 'string', example: 'bun' },
          version: { type: 'string', example: '1.0.0' },
          db: { type: 'string', enum: ['connected', 'disconnected'] },
          dbError: { type: 'string' },
          activeSessions: { type: 'integer', example: 2 },
          timestamp: { type: 'string', format: 'date-time' },
        },
      },
      ApiKeyItem: {
        type: 'object',
        required: ['id', 'name', 'keyPrefix', 'isActive', 'createdAt'],
        properties: {
          id: { type: 'string', format: 'uuid' },
          name: { type: 'string', example: 'Invoo Production Key' },
          owner: {
            type: ['string', 'null'],
            maxLength: 150,
            example: 'Invoo Backend Production',
            description: 'Pemilik atau aplikasi pengguna API key.',
          },
          description: {
            type: ['string', 'null'],
            example: 'Key khusus untuk integrasi blast undangan & status RSVP Invoo.',
            description: 'Catatan atau tujuan penggunaan API key.',
          },
          tenantScope: {
            type: ['string', 'null'],
            maxLength: 100,
            example: null,
            description: 'Scope tenant opsional. Nilai `null` berarti multi-tenant (semua sesi).',
          },
          keyPrefix: { type: 'string', example: 'wapi_live_a1b2c3' },
          isActive: { type: 'boolean' },
          lastUsedAt: { type: ['string', 'null'], format: 'date-time' },
          createdAt: { type: 'string', format: 'date-time' },
        },
      },
      CreateApiKeyRequest: {
        type: 'object',
        required: ['name'],
        properties: {
          name: { type: 'string', minLength: 2, maxLength: 100, example: 'Invoo Production Key' },
          owner: {
            type: 'string',
            maxLength: 150,
            example: 'Invoo Backend Production',
            description: 'Opsional: nama aplikasi, tim, atau layanan pemilik API key.',
          },
          description: {
            type: 'string',
            example: 'Key khusus integrasi backend Invoo untuk seluruh user.',
            description: 'Opsional: deskripsi fungsi/peruntukan API key.',
          },
          tenantScope: {
            type: ['string', 'null'],
            maxLength: 100,
            example: null,
            description: 'Opsional: batasi ke tenant tertentu; biarkan `null` untuk akses multi-tenant (semua sesi).',
          },
        },
      },
      UpdateApiKeyRequest: {
        type: 'object',
        properties: {
          name: { type: 'string', minLength: 2, maxLength: 100, example: 'Invoo Prod Key v2' },
          owner: {
            type: ['string', 'null'],
            maxLength: 150,
            example: 'Invoo Backend Production',
          },
          description: {
            type: ['string', 'null'],
            example: 'Digunakan untuk blast undangan & webhook status RSVP.',
          },
          tenantScope: {
            type: ['string', 'null'],
            maxLength: 100,
            example: null,
            description: 'Set `null` agar key dapat mengakses seluruh sesi multi-tenant.',
          },
          isActive: {
            type: 'boolean',
            example: true,
            description: 'Aktifkan kembali atau nonaktifkan (revoke sementara) API key.',
          },
        },
      },
      CreateApiKeyResponse: {
        type: 'object',
        required: ['id', 'name', 'keyPrefix', 'apiKey', 'note'],
        properties: {
          id: { type: 'string', format: 'uuid' },
          name: { type: 'string' },
          owner: { type: ['string', 'null'], maxLength: 150, example: 'Invoo Backend Production' },
          description: { type: ['string', 'null'], example: 'Key khusus integrasi backend Invoo.' },
          tenantScope: { type: ['string', 'null'], maxLength: 100, example: null },
          keyPrefix: { type: 'string' },
          apiKey: { type: 'string', example: 'wapi_live_0123456789abcdef0123456789abcdef' },
          note: { type: 'string' },
        },
      },
      SessionMemoryMetrics: {
        type: 'object',
        description: 'Estimasi penggunaan memori (RAM) real-time per sesi WhatsApp.',
        required: [
          'isActiveSocket',
          'ramMb',
          'stateKb',
          'cachedKeys',
          'queuedMessages',
          'percentOfProcessRss',
        ],
        properties: {
          isActiveSocket: {
            type: 'boolean',
            example: true,
            description: 'Menandakan apakah socket Baileys sesi sedang aktif di memori proses.',
          },
          ramMb: {
            type: 'number',
            example: 14.2,
            description: 'Estimasi pemakaian RAM sesi ini dalam MB.',
          },
          stateKb: {
            type: 'number',
            example: 128.5,
            description: 'Ukuran state & buffer in-memory sesi dalam KB.',
          },
          cachedKeys: {
            type: 'integer',
            example: 64,
            description: 'Jumlah key auth/Signal yang sedang di-cache di memori sesi.',
          },
          queuedMessages: {
            type: 'integer',
            example: 0,
            description: 'Jumlah pesan yang sedang mengantre di background queue sesi ini.',
          },
          percentOfProcessRss: {
            type: 'number',
            example: 15.8,
            description: 'Persentase pemakaian RAM sesi terhadap total RSS proses Bun.',
          },
        },
      },
      SessionSummary: {
        type: 'object',
        required: [
          'id',
          'sessionId',
          'status',
          'authMethod',
          'webhookEvents',
          'autoReconnect',
          'hasQr',
          'createdAt',
          'updatedAt',
        ],
        properties: {
          id: { type: 'string', format: 'uuid' },
          sessionId: { type: 'string', example: 'tenant-acme-01' },
          label: { type: ['string', 'null'] },
          tenantId: { type: ['string', 'null'] },
          phoneNumber: { type: ['string', 'null'] },
          jid: { type: ['string', 'null'] },
          pushName: { type: ['string', 'null'] },
          status: { $ref: '#/components/schemas/SessionStatus' },
          authMethod: { $ref: '#/components/schemas/AuthMethod' },
          webhookUrl: { type: ['string', 'null'], format: 'uri' },
          webhookEvents: {
            type: 'array',
            items: { $ref: '#/components/schemas/WebhookEventName' },
          },
          autoReconnect: { type: 'boolean' },
          metadata: { type: ['object', 'null'], additionalProperties: true },
          expiresAt: { type: ['string', 'null'], format: 'date-time', description: 'null = tanpa batas masa berlaku' },
          hasQr: { type: 'boolean' },
          memory: { $ref: '#/components/schemas/SessionMemoryMetrics' },
          lastConnectedAt: { type: ['string', 'null'], format: 'date-time' },
          lastDisconnectedAt: { type: ['string', 'null'], format: 'date-time' },
          lastError: { type: ['string', 'null'] },
          createdAt: { type: 'string', format: 'date-time' },
          updatedAt: { type: 'string', format: 'date-time' },
        },
      },
      CreateSessionRequest: {
        type: 'object',
        required: ['sessionId'],
        properties: {
          sessionId: { type: 'string', pattern: '^[a-zA-Z0-9_-]{3,100}$', example: 'sales-wa-01' },
          label: { type: 'string', maxLength: 120 },
          tenantId: { type: 'string', maxLength: 100 },
          authMethod: { $ref: '#/components/schemas/AuthMethod', default: 'qr' },
          phoneNumber: { type: 'string', example: '6281234567890' },
          webhookUrl: { type: ['string', 'null'], format: 'uri' },
          webhookSecret: { type: ['string', 'null'], maxLength: 255 },
          webhookEvents: {
            type: 'array',
            items: { $ref: '#/components/schemas/WebhookEventName' },
          },
          autoReconnect: { type: 'boolean', default: true },
          metadata: { type: ['object', 'null'], additionalProperties: true },
          expiresIn: {
            type: 'string',
            enum: [...SESSION_EXPIRY_OPTIONS],
            default: 'never',
            description: 'Masa berlaku sesi sejak dibuat: 1h-24h, 2d-30d, atau never (tanpa batas)',
          },
          welcomeMessage: {
            type: 'string',
            maxLength: 1000,
            description: 'Dikirim sekali ke nomor sesi itu sendiri saat pertama kali tersambung',
          },
        },
      },
      QrResult: {
        type: 'object',
        required: ['sessionId', 'status', 'qr', 'qrDataUrl', 'updatedAt'],
        properties: {
          sessionId: { type: 'string' },
          status: { $ref: '#/components/schemas/SessionStatus' },
          qr: { type: ['string', 'null'] },
          qrDataUrl: { type: ['string', 'null'] },
          updatedAt: { type: ['string', 'null'], format: 'date-time' },
        },
      },
      PairSessionRequest: {
        type: 'object',
        required: ['phoneNumber'],
        properties: {
          phoneNumber: { type: 'string', example: '6281234567890' },
        },
      },
      PairingCodeResult: {
        type: 'object',
        required: ['sessionId', 'phoneNumber', 'pairingCode'],
        properties: {
          sessionId: { type: 'string' },
          phoneNumber: { type: 'string' },
          pairingCode: { type: 'string', example: 'ABCD-EFGH' },
        },
      },
      UpdateWebhookRequest: {
        type: 'object',
        required: ['webhookUrl'],
        properties: {
          webhookUrl: { type: ['string', 'null'], format: 'uri' },
          webhookSecret: { type: ['string', 'null'], maxLength: 255 },
          webhookEvents: {
            type: 'array',
            items: { $ref: '#/components/schemas/WebhookEventName' },
          },
        },
      },
      SendTextRequest: {
        type: 'object',
        required: ['to', 'text'],
        properties: {
          to: { type: 'string', example: '6281234567890' },
          text: { type: 'string', example: 'Hello from WhatsApp API!' },
          externalRef: { type: 'string', maxLength: 128 },
          typingDelayMs: { type: 'integer', minimum: 0, maximum: 30000 },
          quotedMessageId: { type: 'string' },
          async: {
            type: 'boolean',
            default: true,
            description:
              'Jika `true` (default), pesan dimasukkan ke antrean background per-sesi dan langsung mengembalikan HTTP `202 Accepted` (`{ status: "QUEUED", queued: true }`). Jika `false`, menunggu sampai pesan benar-benar terkirim dan mengembalikan HTTP `201 Created` (`{ status: "SENT", queued: false }`).',
          },
          simulateTyping: {
            type: 'boolean',
            default: true,
            description:
              'Jika `true` (default), menjalankan simulasi mengetik manusia multi-burst (`available` → `composing` → jeda `paused` → `composing` → jeda `paused` → kirim). Set `false` untuk mengirim instan tanpa indikator mengetik.',
          },
        },
      },
      SendMediaRequest: {
        type: 'object',
        required: ['to', 'type'],
        description: 'Either mediaUrl or mediaBase64 is required.',
        properties: {
          to: { type: 'string', example: '6281234567890' },
          type: { $ref: '#/components/schemas/MediaMessageType' },
          mediaUrl: { type: 'string', format: 'uri' },
          mediaBase64: { type: 'string' },
          mimeType: { type: 'string', example: 'image/png' },
          fileName: { type: 'string', example: 'invoice.pdf' },
          caption: { type: 'string', maxLength: 4096 },
          externalRef: { type: 'string', maxLength: 128 },
          ptt: { type: 'boolean', description: 'Send audio as voice note (push-to-talk).' },
          async: {
            type: 'boolean',
            default: true,
            description:
              'Jika `true` (default), pesan dimasukkan ke antrean background per-sesi dan langsung mengembalikan HTTP `202 Accepted` (`{ status: "QUEUED", queued: true }`). Jika `false`, menunggu sampai pesan benar-benar terkirim dan mengembalikan HTTP `201 Created` (`{ status: "SENT", queued: false }`).',
          },
          simulateTyping: {
            type: 'boolean',
            default: true,
            description:
              'Jika `true` (default), menjalankan simulasi mengetik manusia multi-burst (`available` → `composing` → jeda `paused` → `composing` → jeda `paused` → kirim). Set `false` untuk mengirim instan tanpa indikator mengetik.',
          },
        },
      },
      BulkMessageItem: {
        type: 'object',
        required: ['to'],
        description: 'Each item must include text, mediaUrl, or mediaBase64.',
        properties: {
          to: { type: 'string' },
          text: { type: 'string' },
          type: { $ref: '#/components/schemas/MediaMessageType' },
          mediaUrl: { type: 'string', format: 'uri' },
          mediaBase64: { type: 'string' },
          mimeType: { type: 'string' },
          fileName: { type: 'string' },
          caption: { type: 'string' },
          externalRef: { type: 'string' },
          typingDelayMs: { type: 'integer', minimum: 0, maximum: 30000 },
        },
      },
      SendBulkRequest: {
        type: 'object',
        required: ['messages'],
        properties: {
          messages: {
            type: 'array',
            minItems: 1,
            maxItems: 500,
            items: { $ref: '#/components/schemas/BulkMessageItem' },
          },
          minDelayMs: { type: 'integer', minimum: 0, maximum: 60000 },
          maxDelayMs: { type: 'integer', minimum: 0, maximum: 60000 },
        },
      },
      SendMessageResult: {
        type: 'object',
        required: ['messageId', 'toJid', 'status'],
        properties: {
          messageId: { type: 'string' },
          toJid: { type: 'string' },
          status: {
            type: 'string',
            enum: ['QUEUED', 'SENT'],
            example: 'QUEUED',
            description: '`QUEUED` saat masuk antrean background (`async: true`, HTTP 202), atau `SENT` saat sudah terkirim (`async: false`, HTTP 201).',
          },
          queued: {
            type: 'boolean',
            example: true,
            description: '`true` jika dikirim secara asynchronous di background, `false` jika dikirim secara synchronous.',
          },
          externalRef: { type: 'string' },
        },
      },
      SendMediaResult: {
        allOf: [
          { $ref: '#/components/schemas/SendMessageResult' },
          {
            type: 'object',
            required: ['type'],
            properties: {
              type: { type: 'string' },
            },
          },
        ],
      },
      SendBulkResult: {
        type: 'object',
        required: ['batchId', 'total', 'queued'],
        properties: {
          batchId: { type: 'string' },
          total: { type: 'integer' },
          queued: { type: 'boolean' },
        },
      },
      CheckContactsRequest: {
        type: 'object',
        required: ['phones'],
        properties: {
          phones: {
            type: 'array',
            minItems: 1,
            maxItems: 50,
            items: { type: 'string' },
            example: ['6281234567890', '081234567891'],
          },
        },
      },
      ContactCheckResult: {
        type: 'object',
        required: ['input', 'jid', 'exists'],
        properties: {
          input: { type: 'string' },
          jid: { type: 'string' },
          exists: { type: 'boolean' },
        },
      },
      CompactMemoryResult: {
        type: 'object',
        description: 'Hasil optimasi memori manual (pembersihan cache LRU & garbage collection).',
        required: [
          'beforeRssMb',
          'afterRssMb',
          'freedMb',
          'flushedCaches',
          'maxEngineRamMb',
        ],
        properties: {
          beforeRssMb: { type: 'number', example: 214.5 },
          afterRssMb: { type: 'number', example: 162.3 },
          freedMb: { type: 'number', example: 52.2 },
          flushedCaches: {
            type: 'integer',
            example: 4,
            description: 'Jumlah cache in-memory sesi yang dibersihkan (tetap aman karena tersimpan di PostgreSQL).',
          },
          maxEngineRamMb: {
            type: 'number',
            example: 500,
            description: 'Batas keras RAM engine (`MAX_ENGINE_RAM_MB`).',
          },
        },
      },
      DashboardOverviewResponse: {
        type: 'object',
        required: ['sessions', 'messages', 'system', 'dbConnected', 'timestamp'],
        properties: {
          sessions: {
            type: 'object',
            description: 'Ringkasan status seluruh sesi WhatsApp.',
            properties: {
              total: { type: 'integer', example: 4 },
              connected: { type: 'integer', example: 3 },
              connecting: { type: 'integer', example: 0 },
              pendingAuth: { type: 'integer', example: 1 },
              disconnected: { type: 'integer', example: 0 },
              loggedOut: { type: 'integer', example: 0 },
              activeSockets: { type: 'integer', example: 3 },
            },
            additionalProperties: true,
          },
          messages: {
            type: 'object',
            description: 'Metrik agregat pesan masuk, terkirim, dan gagal.',
            properties: {
              total: { type: 'integer', example: 1250 },
              sent: { type: 'integer', example: 800 },
              received: { type: 'integer', example: 440 },
              failed: { type: 'integer', example: 10 },
            },
            additionalProperties: true,
          },
          system: {
            type: 'object',
            required: ['processMemory', 'hostMemory', 'cpu', 'ramHistory'],
            properties: {
              processMemory: {
                type: 'object',
                description:
                  'Penggunaan memori proses Bun (RSS, Heap Total, Heap Used, External) beserta indikator budget hard limit engine.',
                properties: {
                  rssBytes: { type: 'integer', example: 94371840 },
                  heapTotalBytes: { type: 'integer', example: 31457280 },
                  heapUsedBytes: { type: 'integer', example: 20971520 },
                  externalBytes: { type: 'integer', example: 4194304 },
                  maxEngineRamMb: {
                    type: 'number',
                    example: 500,
                    description: 'Batas keras RAM engine dari `MAX_ENGINE_RAM_MB`.',
                  },
                  engineBudgetPercent: {
                    type: 'number',
                    example: 18.0,
                    description: 'Persentase pemakaian RSS proses terhadap `MAX_ENGINE_RAM_MB`.',
                  },
                  engineHeadroomMb: {
                    type: 'number',
                    example: 410.0,
                    description: 'Sisa ruang RAM yang tersedia sebelum menyentuh batas keras engine.',
                  },
                  lowMemoryMode: {
                    type: 'boolean',
                    example: true,
                    description: 'Status aktif Ultra-Compact Memory Mode (`WA_LOW_MEMORY_MODE`).',
                  },
                },
                additionalProperties: true,
              },
              hostMemory: {
                type: 'object',
                description: 'Penggunaan memori server host.',
                properties: {
                  totalBytes: { type: 'integer', example: 8589934592 },
                  usedBytes: { type: 'integer', example: 4294967296 },
                  freeBytes: { type: 'integer', example: 4294967296 },
                  usedPercent: { type: 'number', example: 50.0 },
                },
                additionalProperties: true,
              },
              cpu: {
                type: 'object',
                description: 'Informasi beban CPU server host.',
                properties: {
                  cores: { type: 'integer', example: 4 },
                  loadAvg: {
                    type: 'array',
                    items: { type: 'number' },
                    example: [0.42, 0.38, 0.31],
                  },
                },
                additionalProperties: true,
              },
              ramHistory: {
                type: 'array',
                description: 'Riwayat sampel penggunaan RAM proses & host untuk grafik real-time.',
                items: {
                  type: 'object',
                  properties: {
                    timestamp: { type: 'string', format: 'date-time' },
                    rssBytes: { type: 'integer' },
                    heapUsedBytes: { type: 'integer' },
                    hostUsedBytes: { type: 'integer' },
                  },
                  additionalProperties: true,
                },
              },
            },
            additionalProperties: true,
          },
          sessionMemory: {
            type: 'object',
            description: 'Ringkasan pemakaian RAM per sesi WhatsApp beserta baseline memori server.',
            properties: {
              processRssMb: { type: 'number', example: 92.4 },
              serverBaselineMb: { type: 'number', example: 49.8 },
              sessionsTotalMb: { type: 'number', example: 42.6 },
              avgActiveSessionMb: { type: 'number', example: 14.2 },
              items: {
                type: 'array',
                description: 'Rincian pemakaian RAM per sesi.',
                items: {
                  allOf: [
                    {
                      type: 'object',
                      properties: {
                        sessionId: { type: 'string', example: 'invoo_u_101' },
                        label: { type: ['string', 'null'], example: 'Invoo User 101' },
                        status: { $ref: '#/components/schemas/SessionStatus' },
                      },
                    },
                    { $ref: '#/components/schemas/SessionMemoryMetrics' },
                  ],
                },
              },
            },
            additionalProperties: true,
          },
          dbConnected: { type: 'boolean', example: true },
          timestamp: { type: 'string', format: 'date-time' },
        },
      },
      DashboardTrafficResponse: {
        type: 'object',
        required: [
          'range',
          'filterSessionId',
          'buckets',
          'multiSessionSeries',
          'perSessionTotals',
          'dbConnected',
        ],
        properties: {
          range: { type: 'string', enum: ['24h', '7d'], example: '24h' },
          filterSessionId: { type: ['string', 'null'], example: null },
          buckets: {
            type: 'array',
            description: 'Titik waktu agregasi trafik pesan (terkirim vs masuk) untuk rentang terpilih.',
            items: {
              type: 'object',
              properties: {
                timestamp: { type: 'string', format: 'date-time' },
                label: { type: 'string', example: '14:00' },
                sent: { type: 'integer', example: 42 },
                received: { type: 'integer', example: 18 },
                total: { type: 'integer', example: 60 },
              },
              additionalProperties: true,
            },
          },
          multiSessionSeries: {
            type: 'array',
            description: 'Seri waktu trafik per sesi untuk grafik breakdown multi-sesi.',
            items: {
              type: 'object',
              properties: {
                sessionId: { type: 'string', example: 'sales-wa-01' },
                label: { type: ['string', 'null'], example: 'CS Penjualan' },
                data: {
                  type: 'array',
                  items: { type: 'integer' },
                },
                total: { type: 'integer', example: 120 },
              },
              additionalProperties: true,
            },
          },
          perSessionTotals: {
            type: 'array',
            description: 'Perbandingan total pesan terkirim, masuk, dan gagal per sesi.',
            items: {
              type: 'object',
              properties: {
                sessionId: { type: 'string', example: 'sales-wa-01' },
                label: { type: ['string', 'null'], example: 'CS Penjualan' },
                sent: { type: 'integer', example: 80 },
                received: { type: 'integer', example: 40 },
                failed: { type: 'integer', example: 2 },
                total: { type: 'integer', example: 120 },
              },
              additionalProperties: true,
            },
          },
          dbConnected: { type: 'boolean', example: true },
        },
      },
    },
  },
  paths: {
    '/health': {
      get: {
        tags: ['Health'],
        summary: 'Health check',
        description: 'Checks PostgreSQL connectivity and reports active WhatsApp session count.',
        responses: {
          '200': {
            description: 'Service health payload',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['success', 'data'],
                  properties: {
                    success: { type: 'boolean', const: true },
                    data: { $ref: '#/components/schemas/HealthData' },
                  },
                },
              },
            },
          },
        },
      },
    },
    '/api/v1/dashboard/overview': {
      get: {
        tags: ['Dashboard & Monitoring'],
        summary: 'Get dashboard overview metrics',
        description:
          'Mengembalikan ringkasan status sesi, metrik pesan, penggunaan memori proses Bun & host, CPU, riwayat RAM real-time, serta status koneksi database.',
        security: apiSecurity,
        responses: {
          '200': {
            description: 'Dashboard overview payload',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['success', 'data'],
                  properties: {
                    success: { type: 'boolean', const: true },
                    data: { $ref: '#/components/schemas/DashboardOverviewResponse' },
                  },
                },
              },
            },
          },
          '401': errorResponse('Unauthorized'),
        },
      },
    },
    '/api/v1/dashboard/traffic': {
      get: {
        tags: ['Dashboard & Monitoring'],
        summary: 'Get multi-session message traffic analytics',
        description:
          'Mengembalikan data trafik pesan berdasarkan rentang waktu (`24h` atau `7d`), seri breakdown multi-sesi, dan total perbandingan per sesi. Dapat difilter berdasarkan `sessionId`.',
        security: apiSecurity,
        parameters: [
          {
            name: 'range',
            in: 'query',
            required: false,
            schema: { type: 'string', enum: ['24h', '7d'], default: '24h' },
            description: 'Rentang waktu agregasi grafik trafik.',
          },
          {
            name: 'sessionId',
            in: 'query',
            required: false,
            schema: { type: 'string' },
            description: 'Filter opsional untuk menampilkan trafik satu sesi tertentu.',
          },
        ],
        responses: {
          '200': {
            description: 'Dashboard traffic payload',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['success', 'data'],
                  properties: {
                    success: { type: 'boolean', const: true },
                    data: { $ref: '#/components/schemas/DashboardTrafficResponse' },
                  },
                },
              },
            },
          },
          '400': errorResponse('Validation error'),
          '401': errorResponse('Unauthorized'),
        },
      },
    },
    '/api/v1/dashboard/gc': {
      post: {
        tags: ['Dashboard & Monitoring'],
        summary: 'Compact memory & trigger GC',
        description:
          'Membersihkan cache in-memory sesi (Signal & socket LRU yang sudah tersimpan aman di PostgreSQL) dan memicu Garbage Collection Bun untuk menurunkan pemakaian RAM.',
        security: apiSecurity,
        responses: {
          '200': {
            description: 'Memory compaction result',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['success', 'data'],
                  properties: {
                    success: { type: 'boolean', const: true },
                    data: { $ref: '#/components/schemas/CompactMemoryResult' },
                  },
                },
              },
            },
          },
          '401': errorResponse('Unauthorized'),
        },
      },
    },
    '/api/v1/api-keys': {
      post: {
        tags: ['API Keys'],
        summary: 'Create API key (Master Key only)',
        security: apiSecurity,
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/CreateApiKeyRequest' },
            },
          },
        },
        responses: {
          '201': {
            description: 'API key created (raw key returned only once)',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean', const: true },
                    data: { $ref: '#/components/schemas/CreateApiKeyResponse' },
                  },
                },
              },
            },
          },
          '400': errorResponse('Validation error'),
          '401': errorResponse('Unauthorized'),
          '403': errorResponse('Master API key required'),
        },
      },
      get: {
        tags: ['API Keys'],
        summary: 'List API keys (Master Key only)',
        security: apiSecurity,
        responses: {
          '200': {
            description: 'List of API keys (key hashes are never returned)',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean', const: true },
                    data: {
                      type: 'object',
                      properties: {
                        items: {
                          type: 'array',
                          items: { $ref: '#/components/schemas/ApiKeyItem' },
                        },
                        count: { type: 'integer' },
                      },
                    },
                  },
                },
              },
            },
          },
          '401': errorResponse('Unauthorized'),
          '403': errorResponse('Master API key required'),
        },
      },
    },
    '/api/v1/api-keys/{id}': {
      patch: {
        tags: ['API Keys'],
        summary: 'Update API key metadata or active status (Master Key only)',
        description:
          'Memperbarui `name`, `owner`, `description`, `tenantScope`, atau mengaktifkan/menonaktifkan (`isActive`) API key.',
        security: apiSecurity,
        parameters: [
          {
            name: 'id',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/UpdateApiKeyRequest' },
            },
          },
        },
        responses: {
          '200': {
            description: 'API key updated',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean', const: true },
                    data: { $ref: '#/components/schemas/ApiKeyItem' },
                  },
                },
              },
            },
          },
          '400': errorResponse('Validation error or invalid UUID'),
          '401': errorResponse('Unauthorized'),
          '403': errorResponse('Master API key required'),
          '404': errorResponse('API key not found'),
        },
      },
      delete: {
        tags: ['API Keys'],
        summary: 'Revoke or permanently delete API key (Master Key only)',
        description:
          'Secara default melakukan soft-revoke (`isActive: false`). Kirim query `?permanent=true` untuk menghapus permanen dari database.',
        security: apiSecurity,
        parameters: [
          {
            name: 'id',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
          {
            name: 'permanent',
            in: 'query',
            required: false,
            schema: { type: 'boolean', default: false },
            description:
              'Jika `true`, hapus baris API key secara permanen. Jika `false` (default), lakukan soft-revoke (`isActive: false`).',
          },
        ],
        responses: {
          '200': { description: 'API key revoked or permanently deleted' },
          '400': errorResponse('Invalid UUID'),
          '401': errorResponse('Unauthorized'),
          '403': errorResponse('Master API key required'),
          '404': errorResponse('API key not found'),
        },
      },
    },
    '/api/v1/sessions': {
      post: {
        tags: ['Sessions'],
        summary: 'Create and start a WhatsApp session',
        security: apiSecurity,
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/CreateSessionRequest' },
            },
          },
        },
        responses: {
          '201': {
            description: 'Session created',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean', const: true },
                    data: { $ref: '#/components/schemas/SessionSummary' },
                  },
                },
              },
            },
          },
          '400': errorResponse('Validation error'),
          '401': errorResponse('Unauthorized'),
          '409': errorResponse('Session already exists'),
          '503': errorResponse('ENGINE_MEMORY_LIMIT_REACHED — batas keras RAM engine (`MAX_ENGINE_RAM_MB`) tercapai'),
        },
      },
      get: {
        tags: ['Sessions'],
        summary: 'List sessions',
        security: apiSecurity,
        parameters: [
          {
            name: 'tenantId',
            in: 'query',
            required: false,
            schema: { type: 'string' },
          },
          {
            name: 'status',
            in: 'query',
            required: false,
            schema: { $ref: '#/components/schemas/SessionStatus' },
          },
        ],
        responses: {
          '200': {
            description: 'List of sessions',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean', const: true },
                    data: {
                      type: 'object',
                      properties: {
                        items: {
                          type: 'array',
                          items: { $ref: '#/components/schemas/SessionSummary' },
                        },
                        count: { type: 'integer' },
                      },
                    },
                  },
                },
              },
            },
          },
          '401': errorResponse('Unauthorized'),
        },
      },
    },
    '/api/v1/sessions/{sessionId}': {
      get: {
        tags: ['Sessions'],
        summary: 'Get session details',
        security: apiSecurity,
        parameters: [sessionIdParam],
        responses: {
          '200': {
            description: 'Session detail',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean', const: true },
                    data: { $ref: '#/components/schemas/SessionSummary' },
                  },
                },
              },
            },
          },
          '401': errorResponse('Unauthorized'),
          '404': errorResponse('Session not found'),
        },
      },
      delete: {
        tags: ['Sessions'],
        summary: 'Delete session',
        security: apiSecurity,
        parameters: [sessionIdParam],
        responses: {
          '200': { description: 'Session deleted' },
          '401': errorResponse('Unauthorized'),
          '404': errorResponse('Session not found'),
        },
      },
    },
    '/api/v1/sessions/{sessionId}/qr': {
      get: {
        tags: ['Sessions'],
        summary: 'Get session QR code (JSON, PNG image, or auto-refresh HTML page)',
        security: apiSecurity,
        parameters: [
          sessionIdParam,
          {
            name: 'format',
            in: 'query',
            required: false,
            schema: { type: 'string', enum: ['json', 'image', 'html'], default: 'json' },
          },
        ],
        responses: {
          '200': {
            description: 'QR code payload, PNG binary, or HTML scan page',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean', const: true },
                    data: { $ref: '#/components/schemas/QrResult' },
                  },
                },
              },
              'image/png': {
                schema: { type: 'string', format: 'binary' },
              },
              'text/html': {
                schema: { type: 'string' },
              },
            },
          },
          '400': errorResponse('Invalid format parameter'),
          '401': errorResponse('Unauthorized'),
          '404': errorResponse('Session or QR not found'),
        },
      },
    },
    '/api/v1/sessions/{sessionId}/pair': {
      post: {
        tags: ['Sessions'],
        summary: 'Request WhatsApp pairing code',
        security: apiSecurity,
        parameters: [sessionIdParam],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/PairSessionRequest' },
            },
          },
        },
        responses: {
          '200': {
            description: 'Pairing code generated',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean', const: true },
                    data: { $ref: '#/components/schemas/PairingCodeResult' },
                  },
                },
              },
            },
          },
          '400': errorResponse('Invalid phone number or body'),
          '401': errorResponse('Unauthorized'),
          '404': errorResponse('Session not found'),
        },
      },
    },
    '/api/v1/sessions/{sessionId}/events': {
      get: {
        tags: ['Sessions'],
        summary: 'Subscribe to real-time session events (Server-Sent Events)',
        security: apiSecurity,
        parameters: [sessionIdParam],
        responses: {
          '200': {
            description: 'SSE event stream (initial `status`, live session/message events, 15s `ping`)',
            content: {
              'text/event-stream': {
                schema: { type: 'string' },
              },
            },
          },
          '401': errorResponse('Unauthorized'),
          '404': errorResponse('Session not found'),
        },
      },
    },
    '/api/v1/sessions/{sessionId}/restart': {
      post: {
        tags: ['Sessions'],
        summary: 'Restart session socket',
        security: apiSecurity,
        parameters: [sessionIdParam],
        responses: {
          '200': { description: 'Session restarted' },
          '401': errorResponse('Unauthorized'),
          '404': errorResponse('Session not found'),
          '503': errorResponse('ENGINE_MEMORY_LIMIT_REACHED — batas keras RAM engine (`MAX_ENGINE_RAM_MB`) tercapai'),
        },
      },
    },
    '/api/v1/sessions/{sessionId}/disconnect': {
      post: {
        tags: ['Sessions'],
        summary: 'Disconnect session without logging out',
        security: apiSecurity,
        parameters: [sessionIdParam],
        responses: {
          '200': { description: 'Session disconnected' },
          '401': errorResponse('Unauthorized'),
          '404': errorResponse('Session not found'),
        },
      },
    },
    '/api/v1/sessions/{sessionId}/logout': {
      post: {
        tags: ['Sessions'],
        summary: 'Log out session and clear credentials',
        security: apiSecurity,
        parameters: [sessionIdParam],
        responses: {
          '200': { description: 'Session logged out' },
          '401': errorResponse('Unauthorized'),
          '404': errorResponse('Session not found'),
        },
      },
    },
    '/api/v1/sessions/{sessionId}/webhook': {
      patch: {
        tags: ['Sessions'],
        summary: 'Update session webhook configuration',
        security: apiSecurity,
        parameters: [sessionIdParam],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/UpdateWebhookRequest' },
            },
          },
        },
        responses: {
          '200': {
            description: 'Webhook updated',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean', const: true },
                    data: { $ref: '#/components/schemas/SessionSummary' },
                  },
                },
              },
            },
          },
          '400': errorResponse('Validation error'),
          '401': errorResponse('Unauthorized'),
          '404': errorResponse('Session not found'),
        },
      },
    },
    '/api/v1/sessions/{sessionId}/messages/text': {
      post: {
        tags: ['Messages'],
        summary: 'Send text message',
        description:
          'Secara default menggunakan **antrean background async** (`async: true`, HTTP `202 Accepted` dengan `{ status: "QUEUED", queued: true }`) dan **simulasi mengetik manusia multi-burst** (`simulateTyping: true`: `available` → `composing` → jeda `paused` → `composing` → jeda `paused` → kirim). Kirim `async: false` untuk menunggu sampai terkirim (HTTP `201 Created`, `{ status: "SENT", queued: false }`).',
        security: apiSecurity,
        parameters: [sessionIdParam],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/SendTextRequest' },
            },
          },
        },
        responses: {
          '201': {
            description: 'Message sent synchronously (`async: false`)',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean', const: true },
                    data: { $ref: '#/components/schemas/SendMessageResult' },
                  },
                },
                example: {
                  success: true,
                  data: {
                    messageId: '3EB0C1234567890ABCDEF',
                    toJid: '6281234567890@s.whatsapp.net',
                    status: 'SENT',
                    queued: false,
                    externalRef: 'rsvp-1001',
                  },
                },
              },
            },
          },
          '202': {
            description: 'Message queued for background sending with human typing simulation (`async: true`, default)',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean', const: true },
                    data: { $ref: '#/components/schemas/SendMessageResult' },
                  },
                },
                example: {
                  success: true,
                  data: {
                    messageId: '3EB0C1234567890ABCDEF',
                    toJid: '6281234567890@s.whatsapp.net',
                    status: 'QUEUED',
                    queued: true,
                    externalRef: 'rsvp-1001',
                  },
                },
              },
            },
          },
          '400': errorResponse('Validation or phone number error'),
          '401': errorResponse('Unauthorized'),
          '404': errorResponse('Session not found'),
          '409': errorResponse('Session not connected'),
        },
      },
    },
    '/api/v1/sessions/{sessionId}/messages/media': {
      post: {
        tags: ['Messages'],
        summary: 'Send media message (image, document, video, audio)',
        description:
          'Secara default menggunakan **antrean background async** (`async: true`, HTTP `202 Accepted` dengan `{ status: "QUEUED", queued: true }`) dan **simulasi mengetik manusia multi-burst** (`simulateTyping: true`: `available` → `composing` → jeda `paused` → `composing` → jeda `paused` → kirim). Kirim `async: false` untuk menunggu sampai terkirim (HTTP `201 Created`, `{ status: "SENT", queued: false }`).',
        security: apiSecurity,
        parameters: [sessionIdParam],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/SendMediaRequest' },
            },
          },
        },
        responses: {
          '201': {
            description: 'Media message sent synchronously (`async: false`)',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean', const: true },
                    data: { $ref: '#/components/schemas/SendMediaResult' },
                  },
                },
                example: {
                  success: true,
                  data: {
                    messageId: '3EB0C1234567890ABCDEF',
                    toJid: '6281234567890@s.whatsapp.net',
                    type: 'image',
                    status: 'SENT',
                    queued: false,
                    externalRef: 'rsvp-1002',
                  },
                },
              },
            },
          },
          '202': {
            description: 'Media message queued for background sending with human typing simulation (`async: true`, default)',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean', const: true },
                    data: { $ref: '#/components/schemas/SendMediaResult' },
                  },
                },
                example: {
                  success: true,
                  data: {
                    messageId: '3EB0C1234567890ABCDEF',
                    toJid: '6281234567890@s.whatsapp.net',
                    type: 'image',
                    status: 'QUEUED',
                    queued: true,
                    externalRef: 'rsvp-1002',
                  },
                },
              },
            },
          },
          '400': errorResponse('Validation or phone number error'),
          '401': errorResponse('Unauthorized'),
          '404': errorResponse('Session not found'),
          '409': errorResponse('Session not connected'),
        },
      },
    },
    '/api/v1/sessions/{sessionId}/messages/bulk': {
      post: {
        tags: ['Messages'],
        summary: 'Queue bulk messages',
        security: apiSecurity,
        parameters: [sessionIdParam],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/SendBulkRequest' },
            },
          },
        },
        responses: {
          '202': {
            description: 'Bulk batch queued',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean', const: true },
                    data: { $ref: '#/components/schemas/SendBulkResult' },
                  },
                },
              },
            },
          },
          '400': errorResponse('Validation error'),
          '401': errorResponse('Unauthorized'),
          '404': errorResponse('Session not found'),
          '409': errorResponse('Session not connected'),
        },
      },
    },
    '/api/v1/sessions/{sessionId}/messages': {
      get: {
        tags: ['Messages'],
        summary: 'List message history for a session',
        security: apiSecurity,
        parameters: [
          sessionIdParam,
          {
            name: 'limit',
            in: 'query',
            required: false,
            schema: { type: 'integer', minimum: 1, maximum: 200, default: 50 },
          },
          {
            name: 'offset',
            in: 'query',
            required: false,
            schema: { type: 'integer', minimum: 0, default: 0 },
          },
          {
            name: 'externalRef',
            in: 'query',
            required: false,
            schema: { type: 'string' },
          },
          {
            name: 'direction',
            in: 'query',
            required: false,
            schema: { type: 'string', enum: ['inbound', 'outbound'] },
          },
        ],
        responses: {
          '200': {
            description: 'Paginated message list',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean', const: true },
                    data: {
                      type: 'object',
                      properties: {
                        items: { type: 'array', items: { type: 'object', additionalProperties: true } },
                        limit: { type: 'integer' },
                        offset: { type: 'integer' },
                      },
                    },
                  },
                },
              },
            },
          },
          '400': errorResponse('Validation error'),
          '401': errorResponse('Unauthorized'),
          '404': errorResponse('Session not found'),
        },
      },
    },
    '/api/v1/sessions/{sessionId}/contacts/check': {
      post: {
        tags: ['Contacts'],
        summary: 'Check whether phone numbers are registered on WhatsApp',
        security: apiSecurity,
        parameters: [sessionIdParam],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/CheckContactsRequest' },
            },
          },
        },
        responses: {
          '200': {
            description: 'Contact check results',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean', const: true },
                    data: {
                      type: 'object',
                      properties: {
                        items: {
                          type: 'array',
                          items: { $ref: '#/components/schemas/ContactCheckResult' },
                        },
                        count: { type: 'integer' },
                      },
                    },
                  },
                },
              },
            },
          },
          '400': errorResponse('Validation error'),
          '401': errorResponse('Unauthorized'),
          '404': errorResponse('Session not found'),
          '409': errorResponse('Session not connected'),
        },
      },
    },
  },
};

export function renderSwaggerDocsHtml(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>WhatsApp Baileys Multi-Session API — Swagger UI</title>
  <link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/swagger-ui-dist@5.18.2/swagger-ui.css" />
  <style>
    *, *::before, *::after { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 0;
      background: #f8fafc;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }
    .wa-topbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      padding: 10px 20px;
      background: #0f172a;
      color: #f8fafc;
      border-bottom: 1px solid #1e293b;
      position: sticky;
      top: 0;
      z-index: 1000;
    }
    .wa-topbar-title {
      font-size: 14px;
      font-weight: 600;
      letter-spacing: 0.01em;
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .wa-topbar-dot {
      width: 8px;
      height: 8px;
      border-radius: 9999px;
      background: #10b981;
      display: inline-block;
    }
    .wa-topbar-links {
      display: flex;
      align-items: center;
      gap: 10px;
      font-size: 13px;
    }
    .wa-topbar-links a {
      color: #cbd5e1;
      text-decoration: none;
      padding: 5px 10px;
      border-radius: 6px;
      border: 1px solid #334155;
      transition: background 0.15s, color 0.15s;
    }
    .wa-topbar-links a:hover {
      background: #1e293b;
      color: #ffffff;
    }
    #swagger-ui {
      max-width: 1400px;
      margin: 0 auto;
    }
    .swagger-ui .topbar {
      display: none;
    }
  </style>
</head>
<body>
  <header class="wa-topbar">
    <div class="wa-topbar-title">
      <span class="wa-topbar-dot" aria-hidden="true"></span>
      <span>WhatsApp Baileys Multi-Session API — Swagger UI</span>
    </div>
    <nav class="wa-topbar-links" aria-label="Navigasi dokumentasi">
      <a href="/dashboard">Dashboard</a>
      <a href="/openapi.json" target="_blank" rel="noopener noreferrer">OpenAPI JSON</a>
    </nav>
  </header>
  <div id="swagger-ui"></div>
  <script src="https://cdn.jsdelivr.net/npm/swagger-ui-dist@5.18.2/swagger-ui-bundle.js"></script>
  <script>
    window.addEventListener('DOMContentLoaded', () => {
      window.ui = SwaggerUIBundle({
        url: '/openapi.json',
        dom_id: '#swagger-ui',
        persistAuthorization: true,
        filter: true,
        docExpansion: 'list',
        tryItOutEnabled: true,
        displayRequestDuration: true,
        deepLinking: true,
      });
    });
  </script>
</body>
</html>`;
}

export const renderScalarDocsHtml = renderSwaggerDocsHtml;
