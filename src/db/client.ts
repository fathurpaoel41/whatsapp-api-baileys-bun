import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { buildDatabaseUrl, env } from '../config/env.ts';
import * as schema from './schema.ts';

let sqlInstance: postgres.Sql | null = null;
let dbInstance: PostgresJsDatabase<typeof schema> | null = null;

/**
 * Returns the lazily initialized postgres.js client singleton.
 * Does NOT open a connection until the first query is executed.
 */
export function getSql(): postgres.Sql {
  if (!sqlInstance) {
    sqlInstance = postgres(buildDatabaseUrl(), {
      max: env.DB_POOL_MAX,
      idle_timeout: 20,
      connect_timeout: 5,
      ssl: env.DB_SSL ? 'require' : undefined,
      prepare: false,
    });
  }
  return sqlInstance;
}

/**
 * Returns the lazily initialized Drizzle ORM database instance.
 */
export function getDb(): PostgresJsDatabase<typeof schema> {
  if (!dbInstance) {
    dbInstance = drizzle(getSql(), { schema });
  }
  return dbInstance;
}

/**
 * Performs a lightweight connectivity check against PostgreSQL.
 */
export async function checkDbConnection(): Promise<{ connected: boolean; error?: string }> {
  try {
    const sql = getSql();
    await sql`SELECT 1`;
    return { connected: true };
  } catch (err) {
    return {
      connected: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Cleanly closes the PostgreSQL connection pool and resets singletons.
 */
export async function closeDb(): Promise<void> {
  const client = sqlInstance;
  sqlInstance = null;
  dbInstance = null;

  if (client) {
    await client.end({ timeout: 5 });
  }
}
