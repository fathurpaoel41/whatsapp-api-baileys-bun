import {
  BufferJSON,
  initAuthCreds,
  proto,
  type AuthenticationCreds,
  type AuthenticationState,
  type SignalDataSet,
  type SignalDataTypeMap,
  type SignalKeyStore,
} from 'baileys';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { getDb } from '../db/client.ts';
import { waAuthKeys, waSessions } from '../db/schema.ts';
import { createChildLogger } from '../utils/logger.ts';

const authLogger = createChildLogger({ module: 'auth-db' });

/**
 * Splits an array into fixed-size chunks for batched database operations.
 */
export function chunkArray<T>(items: T[], chunkSize: number): T[][] {
  if (chunkSize <= 0) throw new Error('chunkSize must be greater than 0');
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += chunkSize) {
    chunks.push(items.slice(i, i + chunkSize));
  }
  return chunks;
}

/**
 * Serializes Baileys credentials, Signal keys, or protobuf messages using
 * `BufferJSON.replacer` so binary Buffers/Uint8Arrays round-trip safely.
 */
export function serializeBaileysData(value: unknown): string {
  return JSON.stringify(value, BufferJSON.replacer);
}

/**
 * Deserializes Baileys credentials, Signal keys, or protobuf messages using
 * `BufferJSON.reviver`. For `app-state-sync-key`, rehydrates via protobuf
 * `AppStateSyncKeyData.fromObject` as required by Baileys v7.
 */
export function deserializeBaileysData<T = unknown>(
  raw: string,
  keyType?: string,
): T {
  const parsed = JSON.parse(raw, BufferJSON.reviver);
  if (
    keyType === 'app-state-sync-key' &&
    parsed &&
    typeof parsed === 'object'
  ) {
    return proto.Message.AppStateSyncKeyData.fromObject(parsed) as T;
  }
  return parsed as T;
}

/**
 * PostgreSQL-backed Baileys v7 multi-session authentication state.
 * Persists credentials in `wa_sessions.auth_creds` and arbitrary Signal key
 * types (including `message-secret`, `lid-mapping`, `identity-key`, `tctoken`,
 * etc.) in `wa_auth_keys`.
 */
export async function usePostgresAuthState(sessionId: string): Promise<{
  state: AuthenticationState;
  saveCreds: () => Promise<void>;
  clearAuth: () => Promise<void>;
}> {
  const db = getDb();

  const [sessionRow] = await db
    .select({ authCreds: waSessions.authCreds })
    .from(waSessions)
    .where(eq(waSessions.sessionId, sessionId))
    .limit(1);

  const creds: AuthenticationCreds = sessionRow?.authCreds
    ? deserializeBaileysData<AuthenticationCreds>(sessionRow.authCreds)
    : initAuthCreds();

  const keys: SignalKeyStore = {
    async get<T extends keyof SignalDataTypeMap>(
      type: T,
      ids: string[],
    ): Promise<{ [id: string]: SignalDataTypeMap[T] }> {
      const result: { [id: string]: SignalDataTypeMap[T] } = {};
      if (ids.length === 0) {
        return result;
      }

      const keyType = String(type);
      const rows = await db
        .select({
          keyId: waAuthKeys.keyId,
          keyData: waAuthKeys.keyData,
        })
        .from(waAuthKeys)
        .where(
          and(
            eq(waAuthKeys.sessionId, sessionId),
            eq(waAuthKeys.keyType, keyType),
            inArray(waAuthKeys.keyId, ids),
          ),
        );

      for (const row of rows) {
        result[row.keyId] = deserializeBaileysData<SignalDataTypeMap[T]>(
          row.keyData,
          keyType,
        );
      }

      return result;
    },

    async set(data: SignalDataSet): Promise<void> {
      const upserts: Array<{
        sessionId: string;
        keyType: string;
        keyId: string;
        keyData: string;
        updatedAt: Date;
      }> = [];
      const deletionsByType = new Map<string, string[]>();
      const now = new Date();

      for (const [keyType, entries] of Object.entries(
        data as Record<string, Record<string, unknown> | undefined>,
      )) {
        if (!entries) continue;

        for (const [keyId, value] of Object.entries(entries)) {
          if (value === null || value === undefined) {
            let idsToDelete = deletionsByType.get(keyType);
            if (!idsToDelete) {
              idsToDelete = [];
              deletionsByType.set(keyType, idsToDelete);
            }
            idsToDelete.push(keyId);
          } else {
            upserts.push({
              sessionId,
              keyType,
              keyId,
              keyData: serializeBaileysData(value),
              updatedAt: now,
            });
          }
        }
      }

      if (upserts.length === 0 && deletionsByType.size === 0) {
        return;
      }

      let totalDeleted = 0;
      for (const ids of deletionsByType.values()) {
        totalDeleted += ids.length;
      }
      const start = Date.now();

      await db.transaction(async (tx) => {
        for (const chunk of chunkArray(upserts, 400)) {
          await tx
            .insert(waAuthKeys)
            .values(chunk)
            .onConflictDoUpdate({
              target: [
                waAuthKeys.sessionId,
                waAuthKeys.keyType,
                waAuthKeys.keyId,
              ],
              set: {
                keyData: sql`excluded.key_data`,
                updatedAt: sql`excluded.updated_at`,
              },
            });
        }

        for (const [keyType, keyIds] of deletionsByType.entries()) {
          if (keyIds.length === 0) continue;
          await tx
            .delete(waAuthKeys)
            .where(
              and(
                eq(waAuthKeys.sessionId, sessionId),
                eq(waAuthKeys.keyType, keyType),
                inArray(waAuthKeys.keyId, keyIds),
              ),
            );
        }
      });

      if (upserts.length >= 10) {
        authLogger.info(
          {
            sessionId,
            upserted: upserts.length,
            deleted: totalDeleted,
            durationMs: Date.now() - start,
          },
          '[AUTH-DB] Batch Signal auth keys tersimpan ke PostgreSQL',
        );
      } else if (upserts.length > 0 || totalDeleted > 0) {
        authLogger.debug(
          {
            sessionId,
            upserted: upserts.length,
            deleted: totalDeleted,
            durationMs: Date.now() - start,
          },
          '[AUTH-DB] Update Signal auth keys',
        );
      }
    },

    async clear(): Promise<void> {
      await db.delete(waAuthKeys).where(eq(waAuthKeys.sessionId, sessionId));
    },

    async *list<T extends keyof SignalDataTypeMap>(
      type: T,
    ): AsyncIterable<readonly [id: string, value: SignalDataTypeMap[T]]> {
      const keyType = String(type);
      const rows = await db
        .select({
          keyId: waAuthKeys.keyId,
          keyData: waAuthKeys.keyData,
        })
        .from(waAuthKeys)
        .where(
          and(
            eq(waAuthKeys.sessionId, sessionId),
            eq(waAuthKeys.keyType, keyType),
          ),
        );

      for (const row of rows) {
        yield [
          row.keyId,
          deserializeBaileysData<SignalDataTypeMap[T]>(row.keyData, keyType),
        ] as const;
      }
    },

    async *listIds<T extends keyof SignalDataTypeMap>(
      type: T,
    ): AsyncIterable<string> {
      const keyType = String(type);
      const rows = await db
        .select({
          keyId: waAuthKeys.keyId,
        })
        .from(waAuthKeys)
        .where(
          and(
            eq(waAuthKeys.sessionId, sessionId),
            eq(waAuthKeys.keyType, keyType),
          ),
        );

      for (const row of rows) {
        yield row.keyId;
      }
    },
  };

  const saveCreds = async (): Promise<void> => {
    await db
      .update(waSessions)
      .set({
        authCreds: serializeBaileysData(creds),
        updatedAt: new Date(),
      })
      .where(eq(waSessions.sessionId, sessionId));
  };

  const clearAuth = async (): Promise<void> => {
    await db.transaction(async (tx) => {
      await tx.delete(waAuthKeys).where(eq(waAuthKeys.sessionId, sessionId));
      await tx
        .update(waSessions)
        .set({
          authCreds: null,
          updatedAt: new Date(),
        })
        .where(eq(waSessions.sessionId, sessionId));
    });
  };

  return {
    state: { creds, keys },
    saveCreds,
    clearAuth,
  };
}
