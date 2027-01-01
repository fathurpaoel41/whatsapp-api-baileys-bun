import { createHash, timingSafeEqual } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type { Context, MiddlewareHandler } from 'hono';
import { getCookie } from 'hono/cookie';
import { env } from '../config/env.ts';
import { getDb } from '../db/client.ts';
import { waApiKeys } from '../db/schema.ts';
import {
  DASHBOARD_SESSION_COOKIE,
  verifyDashboardSessionToken,
} from '../services/dashboard-auth.service.ts';
import { logger } from '../utils/logger.ts';
import { fail } from '../utils/response.ts';

export interface AuthContext {
  isMaster: boolean;
  keyId?: string;
  keyName: string;
  owner?: string | null;
  tenantScope?: string | null;
}

export type AuthVariables = {
  auth: AuthContext;
};

/**
 * Computes a lowercase hex SHA-256 hash of a raw API key.
 */
export function hashApiKey(rawKey: string): string {
  return createHash('sha256').update(rawKey, 'utf8').digest('hex');
}

/**
 * Extracts an API key / token from either X-Api-Key or Authorization: Bearer <token>.
 */
function extractAuthHeaderToken(c: Context): { token: string; source: 'header' | 'bearer' } | null {
  const headerKey = c.req.header('X-Api-Key')?.trim();
  if (headerKey) {
    return { token: headerKey, source: 'header' };
  }

  const authHeader = c.req.header('Authorization')?.trim();
  if (!authHeader) {
    return null;
  }

  const match = /^Bearer\s+(.+)$/i.exec(authHeader);
  const bearerToken = match?.[1]?.trim();
  return bearerToken ? { token: bearerToken, source: 'bearer' } : null;
}

/**
 * Constant-time string comparison using equal-length SHA-256 digests so
 * neither content nor length leaks via timing.
 */
function safeCompare(a: string, b: string): boolean {
  if (!a || !b) return false;
  const aDigest = createHash('sha256').update(a, 'utf8').digest();
  const bDigest = createHash('sha256').update(b, 'utf8').digest();
  return timingSafeEqual(aDigest, bDigest);
}

/**
 * Creates Hono middleware authenticating requests against a valid dashboard login
 * session (`wa_session` cookie or Bearer session token), MASTER_API_KEY, or an active
 * hashed API key stored in PostgreSQL (`wa_api_keys`).
 */
export function createApiKeyAuth(options?: {
  skipDbAuth?: boolean;
}): MiddlewareHandler<{ Variables: AuthVariables }> {
  return async (c, next) => {
    const headerAuth = extractAuthHeaderToken(c);

    if (!headerAuth) {
      const cookieToken = getCookie(c, DASHBOARD_SESSION_COOKIE)?.trim();
      if (cookieToken) {
        const session = verifyDashboardSessionToken(cookieToken);
        if (session) {
          c.set('auth', {
            isMaster: true,
            keyName: 'dashboard-login',
            owner: session.u,
            tenantScope: null,
          });
          await next();
          return;
        }
      }

      return fail(
        c,
        'UNAUTHORIZED',
        'Missing authentication. Please sign in or provide X-Api-Key / Authorization: Bearer <token>.',
        401,
      );
    }

    const rawKey = headerAuth.token;

    if (safeCompare(rawKey, env.MASTER_API_KEY)) {
      c.set('auth', {
        isMaster: true,
        keyName: 'master',
        owner: 'Master Key',
        tenantScope: null,
      });
      await next();
      return;
    }

    if (headerAuth.source === 'bearer') {
      const session = verifyDashboardSessionToken(rawKey);
      if (session) {
        c.set('auth', {
          isMaster: true,
          keyName: 'dashboard-login',
          owner: session.u,
          tenantScope: null,
        });
        await next();
        return;
      }
    }

    if (options?.skipDbAuth) {
      return fail(c, 'UNAUTHORIZED', 'Invalid API key', 401);
    }

    const keyHash = hashApiKey(rawKey);
    let row:
      | { id: string; name: string; owner: string | null; tenantScope: string | null }
      | undefined;

    try {
      const db = getDb();
      const rows = await db
        .select({
          id: waApiKeys.id,
          name: waApiKeys.name,
          owner: waApiKeys.owner,
          tenantScope: waApiKeys.tenantScope,
        })
        .from(waApiKeys)
        .where(and(eq(waApiKeys.keyHash, keyHash), eq(waApiKeys.isActive, true)))
        .limit(1);

      row = rows[0];

      if (row) {
        void db
          .update(waApiKeys)
          .set({ lastUsedAt: new Date() })
          .where(eq(waApiKeys.id, row.id))
          .catch((err: unknown) => {
            logger.debug({ err, keyId: row?.id }, 'Failed to update API key lastUsedAt');
          });
      }
    } catch (err) {
      logger.warn({ err }, 'Database error while verifying API key');
      return fail(
        c,
        'SERVICE_UNAVAILABLE',
        'Database unavailable while verifying API key',
        503,
      );
    }

    if (!row) {
      return fail(c, 'UNAUTHORIZED', 'Invalid API key', 401);
    }

    c.set('auth', {
      isMaster: false,
      keyId: row.id,
      keyName: row.name,
      owner: row.owner,
      tenantScope: row.tenantScope,
    });
    await next();
  };
}

/**
 * Middleware restricting an endpoint to requests authenticated with MASTER_API_KEY.
 */
export const masterKeyOnly: MiddlewareHandler<{ Variables: AuthVariables }> = async (
  c,
  next,
) => {
  const auth = c.get('auth');
  if (auth?.isMaster !== true) {
    return fail(c, 'FORBIDDEN', 'Master API key is required for this endpoint', 403);
  }
  await next();
};
