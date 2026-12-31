import { randomBytes } from 'node:crypto';
import { desc, eq } from 'drizzle-orm';
import { type Context, Hono } from 'hono';
import { z } from 'zod';
import { getDb } from '../db/client.ts';
import { waApiKeys } from '../db/schema.ts';
import { type AuthVariables, hashApiKey, masterKeyOnly } from '../middleware/auth.ts';
import { logger } from '../utils/logger.ts';
import { fail, ok } from '../utils/response.ts';

const nullableTrimmed = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .optional()
    .transform((value) => {
      if (value === undefined) return undefined;
      if (value === null || value === '') return null;
      return value;
    });

const createApiKeySchema = z.object({
  name: z.string().trim().min(2, 'name must be at least 2 characters').max(100),
  owner: nullableTrimmed(150),
  description: nullableTrimmed(1000),
  tenantScope: nullableTrimmed(100),
});

const updateApiKeySchema = z
  .object({
    name: z.string().trim().min(2, 'name must be at least 2 characters').max(100).optional(),
    owner: nullableTrimmed(150),
    description: nullableTrimmed(1000),
    tenantScope: nullableTrimmed(100),
    isActive: z.boolean().optional(),
  })
  .refine(
    (data) =>
      data.name !== undefined ||
      data.owner !== undefined ||
      data.description !== undefined ||
      data.tenantScope !== undefined ||
      data.isActive !== undefined,
    { message: 'At least one field must be provided for update' },
  );

const uuidSchema = z.string().uuid('id must be a valid UUID');

const apiKeyPublicColumns = {
  id: waApiKeys.id,
  name: waApiKeys.name,
  owner: waApiKeys.owner,
  description: waApiKeys.description,
  tenantScope: waApiKeys.tenantScope,
  keyPrefix: waApiKeys.keyPrefix,
  isActive: waApiKeys.isActive,
  lastUsedAt: waApiKeys.lastUsedAt,
  createdAt: waApiKeys.createdAt,
};

async function parseJsonBody(c: Context): Promise<unknown | undefined> {
  try {
    return await c.req.json();
  } catch {
    return undefined;
  }
}

export function createApiKeyRoutes() {
  const app = new Hono<{ Variables: AuthVariables }>();

  app.use('*', masterKeyOnly);

  app.post('/', async (c) => {
    const body = await parseJsonBody(c);
    if (body === undefined) {
      return fail(c, 'INVALID_JSON', 'Request body must be valid JSON', 400);
    }

    const parsed = createApiKeySchema.safeParse(body);
    if (!parsed.success) {
      return fail(c, 'VALIDATION_ERROR', 'Invalid request body', 400, parsed.error.flatten());
    }

    const rawKey = `wapi_live_${randomBytes(16).toString('hex')}`;
    const keyHash = hashApiKey(rawKey);
    const keyPrefix = rawKey.slice(0, 16);

    try {
      const db = getDb();
      const [created] = await db
        .insert(waApiKeys)
        .values({
          name: parsed.data.name,
          owner: parsed.data.owner ?? null,
          description: parsed.data.description ?? null,
          tenantScope: parsed.data.tenantScope ?? null,
          keyHash,
          keyPrefix,
          isActive: true,
        })
        .returning({
          id: waApiKeys.id,
          name: waApiKeys.name,
          owner: waApiKeys.owner,
          description: waApiKeys.description,
          tenantScope: waApiKeys.tenantScope,
          keyPrefix: waApiKeys.keyPrefix,
          isActive: waApiKeys.isActive,
          createdAt: waApiKeys.createdAt,
        });

      if (!created) {
        return fail(c, 'INTERNAL_ERROR', 'Failed to create API key', 500);
      }

      return ok(
        c,
        {
          id: created.id,
          name: created.name,
          owner: created.owner,
          description: created.description,
          tenantScope: created.tenantScope,
          keyPrefix: created.keyPrefix,
          isActive: created.isActive,
          createdAt: created.createdAt,
          apiKey: rawKey,
          note: 'Save this key now; it will not be shown again.',
        },
        201,
      );
    } catch (err) {
      logger.error({ err }, 'Failed to create API key');
      return fail(c, 'INTERNAL_ERROR', 'Failed to create API key', 500);
    }
  });

  app.get('/', async (c) => {
    try {
      const db = getDb();
      const items = await db
        .select(apiKeyPublicColumns)
        .from(waApiKeys)
        .orderBy(desc(waApiKeys.createdAt));

      return ok(c, { items, count: items.length }, 200);
    } catch (err) {
      logger.error({ err }, 'Failed to list API keys');
      return fail(c, 'INTERNAL_ERROR', 'Failed to list API keys', 500);
    }
  });

  app.patch('/:id', async (c) => {
    const parsedId = uuidSchema.safeParse(c.req.param('id'));
    if (!parsedId.success) {
      return fail(c, 'VALIDATION_ERROR', 'Invalid API key ID', 400, parsedId.error.flatten());
    }

    const body = await parseJsonBody(c);
    if (body === undefined) {
      return fail(c, 'INVALID_JSON', 'Request body must be valid JSON', 400);
    }

    const parsed = updateApiKeySchema.safeParse(body);
    if (!parsed.success) {
      return fail(c, 'VALIDATION_ERROR', 'Invalid request body', 400, parsed.error.flatten());
    }

    const updates: Partial<typeof waApiKeys.$inferInsert> = {};
    if (parsed.data.name !== undefined) updates.name = parsed.data.name;
    if (parsed.data.owner !== undefined) updates.owner = parsed.data.owner;
    if (parsed.data.description !== undefined) updates.description = parsed.data.description;
    if (parsed.data.tenantScope !== undefined) updates.tenantScope = parsed.data.tenantScope;
    if (parsed.data.isActive !== undefined) updates.isActive = parsed.data.isActive;

    try {
      const db = getDb();
      const [updated] = await db
        .update(waApiKeys)
        .set(updates)
        .where(eq(waApiKeys.id, parsedId.data))
        .returning(apiKeyPublicColumns);

      if (!updated) {
        return fail(c, 'API_KEY_NOT_FOUND', 'API key not found', 404);
      }

      return ok(c, updated, 200);
    } catch (err) {
      logger.error({ err, id: parsedId.data }, 'Failed to update API key');
      return fail(c, 'INTERNAL_ERROR', 'Failed to update API key', 500);
    }
  });

  app.delete('/:id', async (c) => {
    const parsedId = uuidSchema.safeParse(c.req.param('id'));
    if (!parsedId.success) {
      return fail(c, 'VALIDATION_ERROR', 'Invalid API key ID', 400, parsedId.error.flatten());
    }

    const permanent = c.req.query('permanent') === 'true';

    try {
      const db = getDb();

      if (permanent) {
        const [deleted] = await db
          .delete(waApiKeys)
          .where(eq(waApiKeys.id, parsedId.data))
          .returning(apiKeyPublicColumns);

        if (!deleted) {
          return fail(c, 'API_KEY_NOT_FOUND', 'API key not found', 404);
        }

        return ok(c, { deleted: true, permanent: true, apiKey: deleted }, 200);
      }

      const [revoked] = await db
        .update(waApiKeys)
        .set({ isActive: false })
        .where(eq(waApiKeys.id, parsedId.data))
        .returning(apiKeyPublicColumns);

      if (!revoked) {
        return fail(c, 'API_KEY_NOT_FOUND', 'API key not found', 404);
      }

      return ok(c, { revoked: true, permanent: false, apiKey: revoked }, 200);
    } catch (err) {
      logger.error(
        { err, id: parsedId.data, permanent },
        permanent ? 'Failed to delete API key' : 'Failed to revoke API key',
      );
      return fail(
        c,
        'INTERNAL_ERROR',
        permanent ? 'Failed to delete API key' : 'Failed to revoke API key',
        500,
      );
    }
  });

  return app;
}
