import { createHmac } from 'node:crypto';
import { describe, expect, test } from 'bun:test';
import { initAuthCreds, proto, type AuthenticationCreds } from 'baileys';
import {
  deserializeBaileysData,
  serializeBaileysData,
} from '../src/whatsapp/postgres-auth-state.ts';
import { computeWebhookSignature } from '../src/whatsapp/webhook-dispatcher.ts';

function isBinary(value: unknown): value is Uint8Array {
  return Buffer.isBuffer(value) || value instanceof Uint8Array;
}

function expectBytesEqual(actual: unknown, expected: Uint8Array): void {
  expect(isBinary(actual)).toBe(true);
  expect(Buffer.from(actual as Uint8Array)).toEqual(Buffer.from(expected));
}

describe('baileys serialization', () => {
  test('round-trips initAuthCreds() preserving binary keys byte-for-byte', () => {
    const creds = initAuthCreds();
    const raw = serializeBaileysData(creds);
    expect(typeof raw).toBe('string');

    const restored = deserializeBaileysData<AuthenticationCreds>(raw);

    expectBytesEqual(restored.noiseKey.public, creds.noiseKey.public);
    expectBytesEqual(restored.noiseKey.private, creds.noiseKey.private);
    expectBytesEqual(restored.signedIdentityKey.public, creds.signedIdentityKey.public);
    expectBytesEqual(restored.signedIdentityKey.private, creds.signedIdentityKey.private);
    expectBytesEqual(
      restored.signedPreKey.keyPair.public,
      creds.signedPreKey.keyPair.public,
    );
    expectBytesEqual(
      restored.signedPreKey.keyPair.private,
      creds.signedPreKey.keyPair.private,
    );
    expectBytesEqual(restored.signedPreKey.signature, creds.signedPreKey.signature);

    expect(restored.pairingEphemeralKeyPair).toBeDefined();
    expectBytesEqual(
      restored.pairingEphemeralKeyPair.public,
      creds.pairingEphemeralKeyPair.public,
    );
    expectBytesEqual(
      restored.pairingEphemeralKeyPair.private,
      creds.pairingEphemeralKeyPair.private,
    );

    expect(restored.advSecretKey).toBe(creds.advSecretKey);
    expect(restored.registrationId).toBe(creds.registrationId);
    expect(restored.signedPreKey.keyId).toBe(creds.signedPreKey.keyId);
    expect(restored.nextPreKeyId).toBe(creds.nextPreKeyId);
    expect(restored.registered).toBe(creds.registered);
  });

  test('round-trips nested Buffer and Uint8Array Signal session/pre-key structures', () => {
    const original = {
      sessionId: 'user-1',
      registrationId: 4242,
      preKey: {
        keyId: 7,
        public: Buffer.from([1, 2, 3, 4, 250, 255]),
        private: new Uint8Array([10, 20, 30, 40, 50]),
      },
      chains: [
        {
          chainKey: Buffer.from('deadbeef', 'hex'),
          messageKeys: {
            '1': new Uint8Array([0, 127, 128, 255]),
            '2': Buffer.from('secret-message-key', 'utf8'),
          },
        },
      ],
      nullable: null,
      active: true,
    };

    const raw = serializeBaileysData(original);
    const restored = deserializeBaileysData<typeof original>(raw);

    expect(restored.sessionId).toBe(original.sessionId);
    expect(restored.registrationId).toBe(original.registrationId);
    expect(restored.preKey.keyId).toBe(original.preKey.keyId);
    expectBytesEqual(restored.preKey.public, original.preKey.public);
    expectBytesEqual(restored.preKey.private, original.preKey.private);
    expect(restored.chains).toHaveLength(1);
    expectBytesEqual(restored.chains[0].chainKey, original.chains[0].chainKey);
    expectBytesEqual(
      restored.chains[0].messageKeys['1'],
      original.chains[0].messageKeys['1'],
    );
    expectBytesEqual(
      restored.chains[0].messageKeys['2'],
      original.chains[0].messageKeys['2'],
    );
    expect(restored.nullable).toBeNull();
    expect(restored.active).toBe(true);
  });

  test('rehydrates app-state-sync-key via proto.Message.AppStateSyncKeyData.fromObject', () => {
    const keyData = Buffer.from('0123456789abcdef0123456789abcdef', 'hex');
    const syncKey = proto.Message.AppStateSyncKeyData.create({
      keyData,
      fingerprint: {
        rawId: 12345,
        currentIndex: 3,
        deviceIndexes: [0, 1, 2],
      },
      timestamp: 1_700_000_000,
    });

    const raw = serializeBaileysData(syncKey);
    const restored = deserializeBaileysData<proto.Message.AppStateSyncKeyData>(
      raw,
      'app-state-sync-key',
    );

    expect(restored).toBeInstanceOf(proto.Message.AppStateSyncKeyData);
    expectBytesEqual(restored.keyData, keyData);
    expect(restored.fingerprint?.rawId).toBe(12345);
    expect(restored.fingerprint?.currentIndex).toBe(3);
    expect(restored.fingerprint?.deviceIndexes).toEqual([0, 1, 2]);
    expect(Number(restored.timestamp)).toBe(1_700_000_000);
  });
});

describe('computeWebhookSignature', () => {
  test('returns deterministic sha256=<64 hex chars> matching HMAC-SHA256', () => {
    const secret = 'whsec_test_secret_123';
    const timestamp = '2026-12-31T00:00:00.000Z';
    const rawBody = JSON.stringify({ event: 'message.received', sessionId: 'user-1' });

    const sig1 = computeWebhookSignature(secret, timestamp, rawBody);
    const sig2 = computeWebhookSignature(secret, timestamp, rawBody);
    const expectedHex = createHmac('sha256', secret)
      .update(`${timestamp}.${rawBody}`)
      .digest('hex');

    expect(sig1).toBe(sig2);
    expect(sig1).toBe(`sha256=${expectedHex}`);
    expect(sig1).toMatch(/^sha256=[0-9a-f]{64}$/);
  });

  test('produces different signatures when secret, timestamp, or body changes', () => {
    const base = computeWebhookSignature('secret-a', '2026-01-01T00:00:00.000Z', '{"a":1}');
    const diffSecret = computeWebhookSignature('secret-b', '2026-01-01T00:00:00.000Z', '{"a":1}');
    const diffTime = computeWebhookSignature('secret-a', '2026-01-01T00:00:01.000Z', '{"a":1}');
    const diffBody = computeWebhookSignature('secret-a', '2026-01-01T00:00:00.000Z', '{"a":2}');

    expect(diffSecret).not.toBe(base);
    expect(diffTime).not.toBe(base);
    expect(diffBody).not.toBe(base);
  });
});
