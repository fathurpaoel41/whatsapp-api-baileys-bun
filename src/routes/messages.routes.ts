import { type Context, Hono } from 'hono';
import { z } from 'zod';
import type { ISessionManager } from '../types/contracts.ts';
import { logger } from '../utils/logger.ts';
import { fail, ok } from '../utils/response.ts';

const mediaTypeSchema = z.enum(['image', 'document', 'video', 'audio']);

const sendTextSchema = z.object({
  to: z.string().trim().min(3, 'to is required').max(120),
  text: z.string().min(1, 'text cannot be empty').max(65536),
  externalRef: z.string().trim().max(128).optional(),
  typingDelayMs: z.coerce.number().int().min(0).max(30000).optional(),
  quotedMessageId: z.string().trim().min(1).max(255).optional(),
  async: z.boolean().optional(),
  simulateTyping: z.boolean().optional(),
});

const sendMediaSchema = z
  .object({
    to: z.string().trim().min(3, 'to is required').max(120),
    type: mediaTypeSchema,
    mediaUrl: z.string().trim().url('mediaUrl must be a valid URL').optional(),
    mediaBase64: z.string().trim().min(1).optional(),
    mimeType: z.string().trim().max(120).optional(),
    fileName: z.string().trim().max(255).optional(),
    caption: z.string().max(4096).optional(),
    externalRef: z.string().trim().max(128).optional(),
    ptt: z.boolean().optional(),
    async: z.boolean().optional(),
    simulateTyping: z.boolean().optional(),
  })
  .refine((data) => Boolean(data.mediaUrl || data.mediaBase64), {
    message: 'Either mediaUrl or mediaBase64 is required',
    path: ['mediaUrl'],
  });

const bulkMessageItemSchema = z
  .object({
    to: z.string().trim().min(3).max(120),
    text: z.string().min(1).max(65536).optional(),
    type: mediaTypeSchema.optional(),
    mediaUrl: z.string().trim().url().optional(),
    mediaBase64: z.string().trim().min(1).optional(),
    mimeType: z.string().trim().max(120).optional(),
    fileName: z.string().trim().max(255).optional(),
    caption: z.string().max(4096).optional(),
    externalRef: z.string().trim().max(128).optional(),
    typingDelayMs: z.coerce.number().int().min(0).max(30000).optional(),
  })
  .refine((item) => Boolean(item.text || item.mediaUrl || item.mediaBase64), {
    message: 'Each bulk message must include text, mediaUrl, or mediaBase64',
  });

const sendBulkSchema = z
  .object({
    messages: z.array(bulkMessageItemSchema).min(1).max(500),
    minDelayMs: z.coerce.number().int().min(0).max(60000).optional(),
    maxDelayMs: z.coerce.number().int().min(0).max(60000).optional(),
  })
  .refine(
    (data) =>
      data.minDelayMs === undefined ||
      data.maxDelayMs === undefined ||
      data.maxDelayMs >= data.minDelayMs,
    {
      message: 'maxDelayMs must be greater than or equal to minDelayMs',
      path: ['maxDelayMs'],
    },
  );

const listMessagesQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
  externalRef: z.string().trim().min(1).max(128).optional(),
  direction: z.enum(['inbound', 'outbound']).optional(),
});

const checkContactsSchema = z.object({
  phones: z.array(z.string().trim().min(3).max(60)).min(1).max(50),
});

async function parseJsonBody(c: Context): Promise<unknown | undefined> {
  try {
    return await c.req.json();
  } catch {
    return undefined;
  }
}

function handleMessageError(c: Context, err: unknown) {
  const errName = err instanceof Error ? err.name : '';
  const message = err instanceof Error ? err.message : 'Unexpected error';
  const lower = message.toLowerCase();

  if (errName === 'SessionNotFoundError' || lower.includes('not found')) {
    return fail(c, 'SESSION_NOT_FOUND', message, 404);
  }
  if (lower.includes('already exists')) {
    return fail(c, 'SESSION_ALREADY_EXISTS', message, 409);
  }
  if (lower.includes('not connected')) {
    return fail(c, 'SESSION_NOT_CONNECTED', message, 409);
  }
  if (
    lower.includes('invalid phone') ||
    lower.includes('phone number') ||
    lower.includes('target phone')
  ) {
    return fail(c, 'INVALID_PHONE_NUMBER', message, 400);
  }

  logger.error({ err }, 'Message route error');
  return fail(c, 'INTERNAL_ERROR', message, 500);
}

/**
 * Mounted at `/api/v1/sessions/:sessionId`.
 */
export function createMessageRoutes(sessionManager: ISessionManager) {
  const app = new Hono();

  app.post('/messages/text', async (c) => {
    const sessionId = c.req.param('sessionId');
    if (!sessionId) {
      return fail(c, 'VALIDATION_ERROR', 'Missing sessionId path parameter', 400);
    }

    const body = await parseJsonBody(c);
    if (body === undefined) {
      return fail(c, 'INVALID_JSON', 'Request body must be valid JSON', 400);
    }

    const parsed = sendTextSchema.safeParse(body);
    if (!parsed.success) {
      return fail(c, 'VALIDATION_ERROR', 'Invalid request body', 400, parsed.error.flatten());
    }

    try {
      const result = await sessionManager.sendText(sessionId, parsed.data);
      return ok(c, result, result.queued ? 202 : 201);
    } catch (err) {
      return handleMessageError(c, err);
    }
  });

  app.post('/messages/media', async (c) => {
    const sessionId = c.req.param('sessionId');
    if (!sessionId) {
      return fail(c, 'VALIDATION_ERROR', 'Missing sessionId path parameter', 400);
    }

    const body = await parseJsonBody(c);
    if (body === undefined) {
      return fail(c, 'INVALID_JSON', 'Request body must be valid JSON', 400);
    }

    const parsed = sendMediaSchema.safeParse(body);
    if (!parsed.success) {
      return fail(c, 'VALIDATION_ERROR', 'Invalid request body', 400, parsed.error.flatten());
    }

    try {
      const result = await sessionManager.sendMedia(sessionId, parsed.data);
      return ok(c, result, result.queued ? 202 : 201);
    } catch (err) {
      return handleMessageError(c, err);
    }
  });

  app.post('/messages/bulk', async (c) => {
    const sessionId = c.req.param('sessionId');
    if (!sessionId) {
      return fail(c, 'VALIDATION_ERROR', 'Missing sessionId path parameter', 400);
    }

    const body = await parseJsonBody(c);
    if (body === undefined) {
      return fail(c, 'INVALID_JSON', 'Request body must be valid JSON', 400);
    }

    const parsed = sendBulkSchema.safeParse(body);
    if (!parsed.success) {
      return fail(c, 'VALIDATION_ERROR', 'Invalid request body', 400, parsed.error.flatten());
    }

    try {
      const result = await sessionManager.sendBulk(sessionId, parsed.data);
      return ok(c, result, 202);
    } catch (err) {
      return handleMessageError(c, err);
    }
  });

  app.get('/messages', async (c) => {
    const sessionId = c.req.param('sessionId');
    if (!sessionId) {
      return fail(c, 'VALIDATION_ERROR', 'Missing sessionId path parameter', 400);
    }

    const rawQuery = {
      limit: c.req.query('limit'),
      offset: c.req.query('offset'),
      externalRef: c.req.query('externalRef') || undefined,
      direction: c.req.query('direction') || undefined,
    };

    const parsed = listMessagesQuerySchema.safeParse(rawQuery);
    if (!parsed.success) {
      return fail(c, 'VALIDATION_ERROR', 'Invalid query parameters', 400, parsed.error.flatten());
    }

    try {
      const result = await sessionManager.listMessages(sessionId, parsed.data);
      return ok(c, result, 200);
    } catch (err) {
      return handleMessageError(c, err);
    }
  });

  app.post('/contacts/check', async (c) => {
    const sessionId = c.req.param('sessionId');
    if (!sessionId) {
      return fail(c, 'VALIDATION_ERROR', 'Missing sessionId path parameter', 400);
    }

    const body = await parseJsonBody(c);
    if (body === undefined) {
      return fail(c, 'INVALID_JSON', 'Request body must be valid JSON', 400);
    }

    const parsed = checkContactsSchema.safeParse(body);
    if (!parsed.success) {
      return fail(c, 'VALIDATION_ERROR', 'Invalid request body', 400, parsed.error.flatten());
    }

    try {
      const items = await sessionManager.checkContacts(sessionId, parsed.data.phones);
      return ok(c, { items, count: items.length }, 200);
    } catch (err) {
      return handleMessageError(c, err);
    }
  });

  return app;
}
