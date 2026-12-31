import type { CacheStore } from 'baileys';
import type { SessionMemoryMetrics } from '../types/contracts.ts';

const MAX_RECURSION_DEPTH = 6;
const MAX_VISITED_NODES = 500;
const DEFAULT_CACHE_MAX_ENTRIES = 240;
const DEFAULT_CACHE_TTL_MS = 90_000;

const BASE_SOCKET_BYTES = 4.5 * 1024 * 1024;
const MAX_START_RSS_DELTA_BYTES = 20 * 1024 * 1024;
const QUEUED_MESSAGE_OVERHEAD_BYTES = 2048;
const STATE_WEIGHT_MULTIPLIER = 2.5;
const PROCESS_RSS_SESSION_BUDGET_RATIO = 0.82;

interface EstimateState {
  seen: WeakSet<object>;
  nodes: number;
}

function estimateRecursive(
  value: unknown,
  depth: number,
  state: EstimateState,
): number {
  if (value === null || value === undefined) return 0;

  const valueType = typeof value;
  if (valueType === 'boolean' || valueType === 'number' || valueType === 'bigint') {
    return 8;
  }
  if (valueType === 'string') {
    return (value as string).length * 2 + 32;
  }
  if (valueType !== 'object') {
    return 0;
  }

  if (state.nodes >= MAX_VISITED_NODES || depth > MAX_RECURSION_DEPTH) {
    return 32;
  }

  const obj = value as object;
  if (state.seen.has(obj)) {
    return 0;
  }
  state.seen.add(obj);
  state.nodes += 1;

  if (ArrayBuffer.isView(obj)) {
    return obj.byteLength + 32;
  }
  if (obj instanceof ArrayBuffer) {
    return obj.byteLength + 32;
  }

  if (Array.isArray(obj)) {
    let total = 32;
    for (let i = 0; i < obj.length; i++) {
      if (state.nodes >= MAX_VISITED_NODES) break;
      total += estimateRecursive(obj[i], depth + 1, state);
    }
    return total;
  }

  if (obj instanceof Map) {
    let total = 48;
    for (const [k, v] of obj.entries()) {
      if (state.nodes >= MAX_VISITED_NODES) break;
      total +=
        estimateRecursive(k, depth + 1, state) +
        estimateRecursive(v, depth + 1, state);
    }
    return total;
  }

  if (obj instanceof Set) {
    let total = 48;
    for (const v of obj.values()) {
      if (state.nodes >= MAX_VISITED_NODES) break;
      total += estimateRecursive(v, depth + 1, state);
    }
    return total;
  }

  let total = 48;
  const record = obj as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (state.nodes >= MAX_VISITED_NODES) break;
    total += key.length * 2 + 16 + estimateRecursive(record[key], depth + 1, state);
  }
  return total;
}

/**
 * Estimates approximate in-memory byte usage for arbitrary JS/protobuf values.
 * Cycle-safe with recursion depth and node visit caps for predictable performance.
 */
export function estimateValueBytes(value: unknown): number {
  return estimateRecursive(value, 0, {
    seen: new WeakSet<object>(),
    nodes: 0,
  });
}

interface CacheEntry {
  value: unknown;
  expiresAt: number;
}

/**
 * Baileys-compatible TTL-LRU CacheStore that tracks approximate retained bytes
 * and entry counts in O(1) amortized time per operation.
 */
export class MeasuredSignalCacheStore implements CacheStore {
  private readonly max: number;
  private readonly ttlMs: number;
  private readonly entries = new Map<string, CacheEntry>();
  private readonly bytesByKey = new Map<string, number>();
  private _totalBytes = 0;

  constructor(options?: { max?: number; ttlMs?: number }) {
    this.max = options?.max ?? DEFAULT_CACHE_MAX_ENTRIES;
    this.ttlMs = options?.ttlMs ?? DEFAULT_CACHE_TTL_MS;
  }

  private removeEntry(key: string): void {
    this.entries.delete(key);
    const prevBytes = this.bytesByKey.get(key);
    if (prevBytes !== undefined) {
      this.bytesByKey.delete(key);
      this._totalBytes -= prevBytes;
    }
  }

  private pruneExpired(now = Date.now()): void {
    for (const [key, entry] of this.entries) {
      if (entry.expiresAt <= now) {
        this.removeEntry(key);
      } else {
        // Entries are appended with constant TTL, so Map order is monotonic by expiresAt.
        break;
      }
    }
  }

  get<T>(key: string): T | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;

    if (entry.expiresAt <= Date.now()) {
      this.removeEntry(key);
      return undefined;
    }

    return entry.value as T;
  }

  set<T>(key: string, value: T): void {
    const now = Date.now();
    const newBytes = estimateValueBytes(value);

    if (this.entries.has(key)) {
      this.removeEntry(key);
    } else if (this.entries.size >= this.max) {
      this.pruneExpired(now);
      while (this.entries.size >= this.max) {
        const oldestKey = this.entries.keys().next().value;
        if (oldestKey === undefined) break;
        this.removeEntry(oldestKey);
      }
    }

    this.entries.set(key, {
      value,
      expiresAt: now + this.ttlMs,
    });
    this.bytesByKey.set(key, newBytes);
    this._totalBytes += newBytes;
  }

  del(key: string): void {
    this.removeEntry(key);
  }

  flushAll(): void {
    this.entries.clear();
    this.bytesByKey.clear();
    this._totalBytes = 0;
  }

  trimOldest(fraction = 0.5): number {
    this.pruneExpired();
    if (this.entries.size === 0 || fraction <= 0) return 0;

    const target = Math.min(
      this.entries.size,
      Math.ceil(this.entries.size * fraction),
    );
    let removed = 0;
    for (const key of Array.from(this.entries.keys())) {
      if (removed >= target) break;
      this.removeEntry(key);
      removed += 1;
    }
    return removed;
  }

  close(): void {
    this.flushAll();
  }

  get totalBytes(): number {
    this.pruneExpired();
    return Math.max(0, this._totalBytes);
  }

  get entryCount(): number {
    this.pruneExpired();
    return this.entries.size;
  }
}

/**
 * Lightweight TTL-LRU cache for Baileys internal socket caches
 * (`msgRetryCounterCache`, `userDevicesCache`, `callOfferCache`).
 * Satisfies both `CacheStore` and `PossiblyExtendedCacheStore` with zero timers.
 */
export class CompactSocketCache extends MeasuredSignalCacheStore {
  constructor(max = 96, ttlMs = 3 * 60 * 1000) {
    super({ max, ttlMs });
  }
}

/**
 * Triggers Bun/JSC garbage collection and heap shrinking when available.
 */
export function runCompactGc(aggressive = false): void {
  try {
    if (typeof Bun !== 'undefined') {
      if (typeof Bun.gc === 'function') {
        Bun.gc(Boolean(aggressive));
      }
      const maybeShrink = (Bun as unknown as { shrink?: () => void }).shrink;
      if (typeof maybeShrink === 'function') {
        maybeShrink();
      }
    }
  } catch {
    // Ignore GC runtime errors
  }
}

export interface SessionMemoryInput {
  sessionId: string;
  isActiveSocket: boolean;
  cachedKeys: number;
  signalCacheBytes: number;
  credsBytes: number;
  qrBytes: number;
  queuedMessages: number;
  startRssDeltaBytes: number;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Computes normalized per-session RAM attribution metrics capped against
 * the process RSS budget so total attributed session RAM never exceeds RSS.
 */
export function computeSessionMemoryMap(
  inputs: SessionMemoryInput[],
  processRssBytes: number,
): Map<string, SessionMemoryMetrics> {
  const result = new Map<string, SessionMemoryMetrics>();
  const rssBytes = Math.max(1, processRssBytes);
  const maxSessionsBudgetBytes = rssBytes * PROCESS_RSS_SESSION_BUDGET_RATIO;

  const activeWeights: Array<{
    input: SessionMemoryInput;
    stateBytes: number;
    rawWeightBytes: number;
  }> = [];

  let sumRawBytes = 0;

  for (const input of inputs) {
    if (!input.isActiveSocket) {
      result.set(input.sessionId, {
        isActiveSocket: false,
        ramMb: 0,
        stateKb: 0,
        cachedKeys: input.cachedKeys,
        queuedMessages: input.queuedMessages,
        percentOfProcessRss: 0,
      });
      continue;
    }

    const stateBytes = Math.max(
      0,
      input.signalCacheBytes +
        input.credsBytes +
        input.qrBytes +
        input.queuedMessages * QUEUED_MESSAGE_OVERHEAD_BYTES,
    );
    const clampedDeltaBytes = Math.min(
      MAX_START_RSS_DELTA_BYTES,
      Math.max(0, input.startRssDeltaBytes),
    );
    const rawWeightBytes =
      BASE_SOCKET_BYTES + clampedDeltaBytes + stateBytes * STATE_WEIGHT_MULTIPLIER;

    activeWeights.push({ input, stateBytes, rawWeightBytes });
    sumRawBytes += rawWeightBytes;
  }

  const targetBytes =
    sumRawBytes > 0 ? Math.min(maxSessionsBudgetBytes, sumRawBytes) : 0;
  const scale = sumRawBytes > 0 ? targetBytes / sumRawBytes : 1;

  for (const { input, stateBytes, rawWeightBytes } of activeWeights) {
    const attributedBytes = rawWeightBytes * scale;
    result.set(input.sessionId, {
      isActiveSocket: true,
      ramMb: round2(attributedBytes / (1024 * 1024)),
      stateKb: round2(stateBytes / 1024),
      cachedKeys: input.cachedKeys,
      queuedMessages: input.queuedMessages,
      percentOfProcessRss: round2((attributedBytes / rssBytes) * 100),
    });
  }

  return result;
}
