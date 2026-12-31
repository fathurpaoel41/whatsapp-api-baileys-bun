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
      'Standalone multi-session WhatsApp HTTP, SSE & Webhook API built with Bun JS, Baileys v7, Hono v4, and PostgreSQL (Drizzle ORM).',
  },
  servers: [
    {
      url: '/',
      description: 'Current server',
    },
  ],
  tags: [
    { name: 'Health', description: 'Service and database health checks' },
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
          name: { type: 'string', example: 'Billing Service' },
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
          name: { type: 'string', minLength: 2, maxLength: 100, example: 'CRM Integration' },
        },
      },
      CreateApiKeyResponse: {
        type: 'object',
        required: ['id', 'name', 'keyPrefix', 'apiKey', 'note'],
        properties: {
          id: { type: 'string', format: 'uuid' },
          name: { type: 'string' },
          keyPrefix: { type: 'string' },
          apiKey: { type: 'string', example: 'wapi_live_0123456789abcdef0123456789abcdef' },
          note: { type: 'string' },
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
          hasQr: { type: 'boolean' },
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
          status: { type: 'string' },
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
      delete: {
        tags: ['API Keys'],
        summary: 'Revoke API key (Master Key only)',
        security: apiSecurity,
        parameters: [
          {
            name: 'id',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
        ],
        responses: {
          '200': { description: 'API key revoked' },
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
            description: 'Message sent',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean', const: true },
                    data: { $ref: '#/components/schemas/SendMessageResult' },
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
            description: 'Media message sent',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    success: { type: 'boolean', const: true },
                    data: { $ref: '#/components/schemas/SendMediaResult' },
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

export function renderScalarDocsHtml(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>WhatsApp Baileys Multi-Session API Docs</title>
</head>
<body>
  <script id="api-reference" data-url="/openapi.json"></script>
  <script src="https://cdn.jsdelivr.net/npm/@scalar/api-reference"></script>
</body>
</html>`;
}
