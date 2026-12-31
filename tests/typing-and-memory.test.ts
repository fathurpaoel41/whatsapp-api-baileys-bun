import { describe, expect, test } from 'bun:test';
import { previewText } from '../src/utils/logger.ts';
import { chunkArray } from '../src/whatsapp/postgres-auth-state.ts';
import { buildHumanTypingPlan } from '../src/whatsapp/session-manager.ts';
import {
  CompactSocketCache,
  MeasuredSignalCacheStore,
  computeSessionMemoryMap,
  estimateValueBytes,
  runCompactGc,
} from '../src/whatsapp/session-memory.ts';

describe('previewText', () => {
  test('returns "-" for null, undefined, empty, and whitespace-only strings', () => {
    expect(previewText(null)).toBe('-');
    expect(previewText(undefined)).toBe('-');
    expect(previewText('')).toBe('-');
    expect(previewText('   \n  ')).toBe('-');
  });

  test('collapses newlines and tabs into single spaces', () => {
    expect(previewText('hello\n\tworld   from\r\nbun')).toBe('hello world from bun');
  });

  test('truncates long text cleanly to maxLen ending with "..."', () => {
    const text = 'abcdefghijklmnopqrstuvwxyz0123456789';
    const result = previewText(text, 15);
    expect(result.length).toBe(15);
    expect(result.endsWith('...')).toBe(true);
    expect(result).toBe('abcdefghijkl...');
  });
});

describe('chunkArray', () => {
  test('splits 812 items with chunk size 400 into lengths [400, 400, 12]', () => {
    const items = Array.from({ length: 812 }, (_, i) => i);
    const chunks = chunkArray(items, 400);
    expect(chunks.map((c) => c.length)).toEqual([400, 400, 12]);
    expect(chunks.flat()).toEqual(items);
  });

  test('returns [] for an empty array', () => {
    expect(chunkArray([], 400)).toEqual([]);
  });

  test('throws when chunk size <= 0', () => {
    expect(() => chunkArray([1, 2, 3], 0)).toThrow();
    expect(() => chunkArray([1, 2, 3], -5)).toThrow();
  });
});

describe('buildHumanTypingPlan', () => {
  test('short text (length = 12) produces 1 burst with positive composingMs and pauseAfterMs', () => {
    const plan = buildHumanTypingPlan(12);
    expect(plan.bursts).toHaveLength(1);
    expect(plan.bursts[0].composingMs).toBeGreaterThan(0);
    expect(plan.bursts[0].pauseAfterMs).toBeGreaterThan(0);
  });

  test('long text (length = 60) produces 2 bursts with mid-typing pause (650..1300) and pre-send pause (500..950)', () => {
    const plan = buildHumanTypingPlan(60);
    expect(plan.bursts).toHaveLength(2);
    expect(plan.bursts[0].pauseAfterMs).toBeGreaterThanOrEqual(650);
    expect(plan.bursts[0].pauseAfterMs).toBeLessThanOrEqual(1300);
    expect(plan.bursts[1].pauseAfterMs).toBeGreaterThanOrEqual(500);
    expect(plan.bursts[1].pauseAfterMs).toBeLessThanOrEqual(950);
  });

  test('custom typingDelayMs = 1000 produces deterministic 1 burst (composingMs = 750, pauseAfterMs = 250)', () => {
    const plan = buildHumanTypingPlan(60, 1000);
    expect(plan.bursts).toEqual([{ composingMs: 750, pauseAfterMs: 250 }]);
  });
});

describe('session-memory helpers', () => {
  test('estimateValueBytes handles null/undefined, primitives, strings, Buffers, and cyclic objects', () => {
    expect(estimateValueBytes(null)).toBe(0);
    expect(estimateValueBytes(undefined)).toBe(0);
    expect(estimateValueBytes(42)).toBe(8);
    expect(estimateValueBytes(true)).toBe(8);
    expect(estimateValueBytes(10n)).toBe(8);

    const str = 'hello';
    expect(estimateValueBytes(str)).toBe(str.length * 2 + 32);

    const buf = Buffer.alloc(64);
    expect(estimateValueBytes(buf)).toBe(64 + 32);

    const cyclic: Record<string, unknown> = { a: 'test' };
    cyclic.self = cyclic;
    expect(estimateValueBytes(cyclic)).toBeGreaterThan(0);
  });

  test('MeasuredSignalCacheStore default cap 240 evicts oldest, tracks overwrite/del/trimOldest/flushAll', () => {
    const cache = new MeasuredSignalCacheStore();
    for (let i = 0; i < 245; i++) {
      cache.set(`k${i}`, `v${i}`);
    }
    expect(cache.entryCount).toBe(240);
    expect(cache.get('k0')).toBeUndefined();
    expect(cache.get('k4')).toBeUndefined();
    expect(cache.get('k5')).toBe('v5');
    expect(cache.get('k244')).toBe('v244');

    const fresh = new MeasuredSignalCacheStore();
    fresh.set('a', 'short');
    const shortBytes = estimateValueBytes('short');
    expect(fresh.totalBytes).toBe(shortBytes);

    const longerVal = 'x'.repeat(200);
    fresh.set('a', longerVal);
    expect(fresh.entryCount).toBe(1);
    expect(fresh.totalBytes).toBe(estimateValueBytes(longerVal));

    fresh.set('b', 'bbb');
    fresh.set('c', 'ccc');
    fresh.set('d', 'ddd');
    expect(fresh.entryCount).toBe(4);

    fresh.del('a');
    expect(fresh.get('a')).toBeUndefined();
    expect(fresh.entryCount).toBe(3);
    expect(fresh.totalBytes).toBe(
      estimateValueBytes('bbb') + estimateValueBytes('ccc') + estimateValueBytes('ddd'),
    );

    const removed = fresh.trimOldest(0.5);
    expect(removed).toBe(2);
    expect(fresh.entryCount).toBe(1);
    expect(fresh.get('d')).toBe('ddd');
    expect(fresh.totalBytes).toBe(estimateValueBytes('ddd'));

    fresh.flushAll();
    expect(fresh.entryCount).toBe(0);
    expect(fresh.totalBytes).toBe(0);
  });

  test('CompactSocketCache defaults to cap 96', () => {
    const cache = new CompactSocketCache();
    for (let i = 0; i < 110; i++) {
      cache.set(`item-${i}`, i);
    }
    expect(cache.entryCount).toBe(96);
    expect(cache.get('item-0')).toBeUndefined();
    expect(cache.get('item-13')).toBeUndefined();
    expect(cache.get('item-14')).toBe(14);
    expect(cache.get('item-109')).toBe(109);
  });

  test('computeSessionMemoryMap attributes 0 MB to inactive, more to busier cache, and caps sum <= processRssMb', () => {
    const map = computeSessionMemoryMap(
      [
        {
          sessionId: 'inactive',
          isActiveSocket: false,
          cachedKeys: 10,
          signalCacheBytes: 1024 * 1024,
          credsBytes: 4096,
          qrBytes: 1024,
          queuedMessages: 2,
          startRssDeltaBytes: 5 * 1024 * 1024,
        },
        {
          sessionId: 'idle',
          isActiveSocket: true,
          cachedKeys: 5,
          signalCacheBytes: 1024,
          credsBytes: 2048,
          qrBytes: 0,
          queuedMessages: 0,
          startRssDeltaBytes: 0,
        },
        {
          sessionId: 'busy',
          isActiveSocket: true,
          cachedKeys: 200,
          signalCacheBytes: 4 * 1024 * 1024,
          credsBytes: 8192,
          qrBytes: 0,
          queuedMessages: 10,
          startRssDeltaBytes: 2 * 1024 * 1024,
        },
      ],
      100 * 1024 * 1024,
    );

    expect(map.get('inactive')?.ramMb).toBe(0);
    expect(map.get('inactive')?.isActiveSocket).toBe(false);
    expect(map.get('busy')!.ramMb).toBeGreaterThan(map.get('idle')!.ramMb);

    const heavyInputs = Array.from({ length: 30 }, (_, i) => ({
      sessionId: `heavy-${i}`,
      isActiveSocket: true,
      cachedKeys: 240,
      signalCacheBytes: 8 * 1024 * 1024,
      credsBytes: 16 * 1024,
      qrBytes: 4 * 1024,
      queuedMessages: 50,
      startRssDeltaBytes: 20 * 1024 * 1024,
    }));

    const processRssMb = 50;
    const heavyMap = computeSessionMemoryMap(heavyInputs, processRssMb * 1024 * 1024);
    const totalRamMb = Array.from(heavyMap.values()).reduce((sum, m) => sum + m.ramMb, 0);
    expect(totalRamMb).toBeLessThanOrEqual(processRssMb);
  });

  test('runCompactGc executes without throwing for false and true', () => {
    expect(() => runCompactGc(false)).not.toThrow();
    expect(() => runCompactGc(true)).not.toThrow();
  });
});
