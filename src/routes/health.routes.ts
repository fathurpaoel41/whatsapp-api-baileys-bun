import { Hono } from 'hono';
import { checkDbConnection } from '../db/client.ts';
import type { ISessionManager } from '../types/contracts.ts';
import { ok } from '../utils/response.ts';

export function createHealthRoutes(sessionManager: ISessionManager) {
  const app = new Hono();

  app.get('/', async (c) => {
    const db = await checkDbConnection();

    return ok(
      c,
      {
        status: db.connected ? 'ok' : 'degraded',
        runtime: 'bun',
        version: '1.0.0',
        db: db.connected ? 'connected' : 'disconnected',
        ...(db.error ? { dbError: db.error } : {}),
        activeSessions: sessionManager.getActiveCount(),
        timestamp: new Date().toISOString(),
      },
      200,
    );
  });

  return app;
}
