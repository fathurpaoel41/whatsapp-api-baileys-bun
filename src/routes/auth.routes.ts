import { type Context, Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import {
  createDashboardSessionToken,
  DASHBOARD_SESSION_COOKIE,
  isSecureRequest,
  verifyDashboardCredentials,
  verifyDashboardSessionToken,
} from '../services/dashboard-auth.service.ts';
import { logger } from '../utils/logger.ts';
import { fail, ok } from '../utils/response.ts';

const loginSchema = z.object({
  username: z.string().trim().min(1, 'Username wajib diisi').max(200),
  password: z.string().min(1, 'Password wajib diisi').max(200),
});

function extractSessionToken(c: Context): string | null {
  const cookieToken = getCookie(c, DASHBOARD_SESSION_COOKIE)?.trim();
  if (cookieToken) {
    return cookieToken;
  }

  const authHeader = c.req.header('Authorization')?.trim();
  if (!authHeader) {
    return null;
  }

  const match = /^Bearer\s+(.+)$/i.exec(authHeader);
  return match?.[1]?.trim() || null;
}

export function createAuthRoutes() {
  const app = new Hono();

  app.post('/login', async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return fail(c, 'INVALID_JSON', 'Request body must be valid JSON', 400);
    }

    const parsed = loginSchema.safeParse(body);
    if (!parsed.success) {
      return fail(c, 'VALIDATION_ERROR', 'Username dan password wajib diisi', 400, parsed.error.flatten());
    }

    const result = await verifyDashboardCredentials(parsed.data.username, parsed.data.password);

    if (!result.ok) {
      if (result.reason === 'NOT_CONFIGURED') {
        return fail(
          c,
          'LOGIN_NOT_CONFIGURED',
          'Login dashboard belum dikonfigurasi. Atur USERNAME dan PASSWORD (bcrypt) di .env.',
          503,
        );
      }

      if (result.reason === 'INVALID_HASH') {
        return fail(
          c,
          'AUTH_CONFIG_ERROR',
          'Format bcrypt PASSWORD di .env tidak valid (pastikan karakter $ di-escape menjadi \\$).',
          500,
        );
      }

      logger.warn({ username: parsed.data.username }, 'Dashboard login failed: invalid credentials');
      return fail(c, 'INVALID_CREDENTIALS', 'Username atau password salah', 401);
    }

    const session = createDashboardSessionToken(result.username);
    const secure = isSecureRequest(c.req.url, c.req.header('x-forwarded-proto'));

    setCookie(c, DASHBOARD_SESSION_COOKIE, session.token, {
      httpOnly: true,
      sameSite: 'Lax',
      secure,
      path: '/',
      maxAge: session.ttlSeconds,
    });

    logger.info({ username: result.username }, 'Dashboard login succeeded');

    return ok(
      c,
      {
        token: session.token,
        user: {
          username: session.username,
          role: session.role,
        },
        expiresAt: session.expiresAt,
      },
      200,
    );
  });

  app.post('/logout', (c) => {
    deleteCookie(c, DASHBOARD_SESSION_COOKIE, { path: '/' });
    return ok(c, { loggedOut: true }, 200);
  });

  app.get('/me', (c) => {
    const token = extractSessionToken(c);
    if (!token) {
      return fail(c, 'UNAUTHORIZED', 'Belum login. Silakan masuk terlebih dahulu.', 401);
    }

    const payload = verifyDashboardSessionToken(token);
    if (!payload) {
      return fail(c, 'UNAUTHORIZED', 'Sesi login tidak valid atau telah berakhir.', 401);
    }

    return ok(
      c,
      {
        authenticated: true,
        user: {
          username: payload.u,
          role: payload.role,
        },
        expiresAt: new Date(payload.exp * 1000).toISOString(),
      },
      200,
    );
  });

  return app;
}
