import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { createApiKeyAuth, type AuthVariables } from './middleware/auth.ts';
import { openApiSpec, renderSwaggerDocsHtml } from './openapi/spec.ts';
import { createApiKeyRoutes } from './routes/api-keys.routes.ts';
import { createAuthRoutes } from './routes/auth.routes.ts';
import { createDashboardUiRoutes } from './routes/dashboard-ui.routes.ts';
import { createDashboardApiRoutes } from './routes/dashboard.routes.ts';
import { createHealthRoutes } from './routes/health.routes.ts';
import { createMessageRoutes } from './routes/messages.routes.ts';
import { createSessionRoutes } from './routes/sessions.routes.ts';
import type { ISessionManager } from './types/contracts.ts';
import { logger } from './utils/logger.ts';
import { fail } from './utils/response.ts';
import { sessionManager as defaultSessionManager } from './whatsapp/session-manager.ts';

export interface CreateAppDeps {
  sessionManager?: ISessionManager;
  skipDbAuth?: boolean;
}

function isQuietPollingRequest(method: string, path: string, status: number): boolean {
  if (method !== 'GET' || status >= 400) return false;
  if (
    path === '/health' ||
    path === '/favicon.ico' ||
    path === '/dashboard' ||
    path.startsWith('/dashboard/') ||
    path === '/api/v1/auth/me' ||
    path === '/api/v1/dashboard/overview' ||
    path === '/api/v1/dashboard/traffic' ||
    path === '/api/v1/sessions'
  ) {
    return true;
  }
  if (/^\/api\/v1\/sessions\/[^/]+$/.test(path)) {
    return true;
  }
  if (/^\/api\/v1\/sessions\/[^/]+\/qr$/.test(path)) {
    return true;
  }
  return false;
}

export function createApp(deps?: CreateAppDeps) {
  const manager = deps?.sessionManager ?? defaultSessionManager;
  const app = new Hono<{ Variables: AuthVariables }>();

  app.use('*', cors());

  app.use('*', async (c, next) => {
    const start = Date.now();
    await next();
    const durationMs = Date.now() - start;
    const method = c.req.method;
    const path = c.req.path;
    const status = c.res.status;
    const message = `[HTTP] ${method} ${path} -> ${status} (${durationMs}ms)`;

    if (isQuietPollingRequest(method, path, status)) {
      logger.debug({ method, path, status, durationMs }, message);
    } else {
      logger.info({ method, path, status, durationMs }, message);
    }
  });

  app.get('/', (c) => c.redirect('/dashboard'));
  app.get('/login', (c) => c.redirect('/dashboard'));
  app.get('/favicon.ico', (c) => c.body(null, 204));
  app.route('/dashboard', createDashboardUiRoutes());
  app.route('/health', createHealthRoutes(manager));
  app.get('/openapi.json', (c) => c.json(openApiSpec));
  app.get('/docs', (c) => c.html(renderSwaggerDocsHtml()));
  app.get('/swagger', (c) => c.redirect('/docs'));

  app.route('/api/v1/auth', createAuthRoutes());

  const api = new Hono<{ Variables: AuthVariables }>();
  api.use('*', createApiKeyAuth({ skipDbAuth: deps?.skipDbAuth }));
  api.route('/api-keys', createApiKeyRoutes());
  api.route('/dashboard', createDashboardApiRoutes(manager));
  api.route('/sessions', createSessionRoutes(manager));
  api.route('/sessions/:sessionId', createMessageRoutes(manager));

  app.route('/api/v1', api);

  app.notFound((c) =>
    fail(c, 'NOT_FOUND', `Route ${c.req.method} ${c.req.path} not found`, 404),
  );

  app.onError((err, c) => {
    logger.error({ err, method: c.req.method, path: c.req.path }, 'Unhandled HTTP error');
    return fail(c, 'INTERNAL_ERROR', err.message || 'Internal server error', 500);
  });

  return app;
}
