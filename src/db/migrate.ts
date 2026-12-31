import path from 'node:path';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { env, getMaskedDatabaseUrl } from '../config/env.ts';
import { logger } from '../utils/logger.ts';
import { closeDb, getDb } from './client.ts';

async function runMigrations(): Promise<void> {
  const migrationsFolder = path.resolve(import.meta.dir, '../../drizzle');
  const maskedUrl = getMaskedDatabaseUrl();

  logger.info({ databaseUrl: maskedUrl, migrationsFolder }, 'Starting database migration');

  try {
    const db = getDb();
    await migrate(db, { migrationsFolder });
    logger.info('Database migration completed successfully');
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error({ err: message, databaseUrl: maskedUrl }, 'Database migration failed');

    console.error(
      [
        '',
        '============================================================',
        'PostgreSQL Migration Gagal / Failed',
        '============================================================',
        `Target URL: ${maskedUrl}`,
        `Error     : ${message}`,
        '',
        'Panduan Troubleshooting (ID / EN):',
        '1. Pastikan server PostgreSQL sedang berjalan.',
        '   Make sure your PostgreSQL server is running.',
        '2. Konfigurasi koneksi di file `.env` menggunakan salah satu cara:',
        '   - Set `DATABASE_URL=postgresql://user:password@host:5432/whatsapp_api_db`',
        '   - Atau set variabel `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`, dan `DB_SSL`.',
        '3. Pastikan database sudah dibuat sebelum menjalankan migrasi:',
        `   CREATE DATABASE "${env.DB_NAME}";`,
        '   (Contoh: `createdb ' + env.DB_NAME + '` atau melalui psql / pgAdmin)',
        '4. Jalankan ulang perintah: `bun run db:migrate`',
        '============================================================',
        '',
      ].join('\n'),
    );

    process.exitCode = 1;
  } finally {
    await closeDb();
  }
}

await runMigrations();
