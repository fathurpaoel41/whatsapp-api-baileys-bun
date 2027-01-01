import { z } from 'zod';

const booleanFromEnv = z
  .union([z.boolean(), z.string()])
  .transform((val) => {
    if (typeof val === 'boolean') return val;
    const normalized = val.trim().toLowerCase();
    return normalized === 'true' || normalized === '1' || normalized === 'yes';
  });

const envSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3100),
  HOST: z.string().min(1).default('0.0.0.0'),
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),

  MASTER_API_KEY: z.string().min(1).default('dev-master-api-key'),

  USERNAME: z.string().optional().default(''),
  PASSWORD: z.string().optional().default(''),
  SESSION_TTL_SECONDS: z.coerce.number().int().min(60).max(2592000).default(86400),

  DATABASE_URL: z.string().optional().default(''),
  DB_HOST: z.string().default('localhost'),
  DB_PORT: z.coerce.number().int().min(1).max(65535).default(5432),
  DB_USERNAME: z.string().optional().default(''),
  DB_USER: z.string().default('postgres'),
  DB_PASSWORD: z.string().default('postgres'),
  DB_NAME: z.string().default('whatsapp_api_db'),
  DB_SSL: booleanFromEnv.default(false),
  DB_POOL_MAX: z.coerce.number().int().min(1).max(100).default(4),

  GLOBAL_WEBHOOK_URL: z.string().optional().default(''),
  GLOBAL_WEBHOOK_SECRET: z.string().optional().default(''),

  WA_BROWSER_NAME: z.string().min(1).default('Invoo-WhatsApp-Gateway'),
  WA_AUTO_RESTORE_ON_BOOT: booleanFromEnv.default(true),
  WA_LOW_MEMORY_MODE: booleanFromEnv.default(true),
  MAX_ENGINE_RAM_MB: z.coerce.number().int().min(128).max(8192).default(500),
});

export type EnvConfig = z.infer<typeof envSchema>;

export const env: EnvConfig = envSchema.parse(process.env);

/**
 * Builds the PostgreSQL connection URL from DATABASE_URL or fallback DB_* variables.
 */
export function buildDatabaseUrl(config: EnvConfig = env): string {
  const directUrl = config.DATABASE_URL?.trim();
  if (directUrl) {
    return directUrl;
  }

  const user = encodeURIComponent(config.DB_USERNAME?.trim() || config.DB_USER);
  const password = encodeURIComponent(config.DB_PASSWORD);
  const host = config.DB_HOST;
  const port = config.DB_PORT;
  const dbName = encodeURIComponent(config.DB_NAME);
  const sslQuery = config.DB_SSL ? '?sslmode=require' : '';

  return `postgresql://${user}:${password}@${host}:${port}/${dbName}${sslQuery}`;
}

export function getMaskedDatabaseUrl(config: EnvConfig = env): string {
  const raw = buildDatabaseUrl(config);
  return raw.replace(/\/\/([^:]+):([^@]+)@/, '//$1:***@');
}
