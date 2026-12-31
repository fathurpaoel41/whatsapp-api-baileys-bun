import { createApp } from './app.ts';
import { env, getMaskedDatabaseUrl } from './config/env.ts';
import { closeDb } from './db/client.ts';
import { logger } from './utils/logger.ts';
import { sessionManager } from './whatsapp/session-manager.ts';

const app = createApp({ sessionManager });

logger.info(
  {
    port: env.PORT,
    host: env.HOST,
    nodeEnv: env.NODE_ENV,
    databaseUrl: getMaskedDatabaseUrl(),
    autoRestoreOnBoot: env.WA_AUTO_RESTORE_ON_BOOT,
  },
  'Starting WhatsApp Baileys Multi-Session API',
);

const server = Bun.serve({
  port: env.PORT,
  hostname: env.HOST,
  fetch: app.fetch,
});

logger.info(
  {
    url: `http://${env.HOST === '0.0.0.0' ? 'localhost' : env.HOST}:${server.port}`,
    dashboard: `http://localhost:${server.port}/dashboard`,
    docs: `http://localhost:${server.port}/docs`,
    swagger: `http://localhost:${server.port}/swagger`,
    health: `http://localhost:${server.port}/health`,
  },
  'Server listening',
);

if (env.WA_AUTO_RESTORE_ON_BOOT) {
  sessionManager.restoreSessionsOnBoot().catch((err) => {
    logger.warn({ err }, 'Session auto-restore skipped or failed on boot');
  });
}

let isShuttingDown = false;

async function shutdown(signal: string) {
  if (isShuttingDown) return;
  isShuttingDown = true;
  logger.info({ signal }, 'Shutting down gracefully...');

  try {
    await sessionManager.shutdownAll();
  } catch (err) {
    logger.error({ err }, 'Error shutting down WhatsApp sessions');
  }

  try {
    server.stop(true);
  } catch (err) {
    logger.error({ err }, 'Error stopping HTTP server');
  }

  try {
    await closeDb();
  } catch (err) {
    logger.error({ err }, 'Error closing database pool');
  }

  logger.info('Shutdown complete');
  process.exit(0);
}

process.on('SIGINT', () => {
  void shutdown('SIGINT');
});

process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});
