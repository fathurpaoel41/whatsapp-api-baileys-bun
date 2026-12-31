import { describe, expect, test } from 'bun:test';
import {
  resolveSessionExpiresAt,
  SESSION_EXPIRY_OPTIONS,
} from '../src/utils/session-expiry.ts';

const NOW = Date.UTC(2026, 0, 1, 0, 0, 0);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

describe('resolveSessionExpiresAt', () => {
  test('never or missing option means no expiry', () => {
    expect(resolveSessionExpiresAt('never', NOW)).toBeNull();
    expect(resolveSessionExpiresAt(undefined, NOW)).toBeNull();
  });

  test('hour presets add the exact duration', () => {
    expect(resolveSessionExpiresAt('1h', NOW)?.getTime()).toBe(NOW + HOUR);
    expect(resolveSessionExpiresAt('3h', NOW)?.getTime()).toBe(NOW + 3 * HOUR);
    expect(resolveSessionExpiresAt('12h', NOW)?.getTime()).toBe(NOW + 12 * HOUR);
  });

  test('24h equals 1 day, and day options go up to 30d', () => {
    expect(resolveSessionExpiresAt('24h', NOW)?.getTime()).toBe(NOW + DAY);
    expect(resolveSessionExpiresAt('7d', NOW)?.getTime()).toBe(NOW + 7 * DAY);
    expect(resolveSessionExpiresAt('30d', NOW)?.getTime()).toBe(NOW + 30 * DAY);
    expect(SESSION_EXPIRY_OPTIONS).not.toContain('31d' as never);
  });

  test('rejects malformed options that bypass validation', () => {
    expect(() => resolveSessionExpiresAt('5m' as never, NOW)).toThrow();
  });
});
