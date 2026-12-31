import pino from 'pino';
import { env } from '../config/env.ts';

const LEVEL_NAMES: Record<number, { label: string; color: string }> = {
  10: { label: 'TRACE', color: '\x1b[90m' },
  20: { label: 'DEBUG', color: '\x1b[36m' },
  30: { label: 'INFO ', color: '\x1b[32m' },
  40: { label: 'WARN ', color: '\x1b[33m' },
  50: { label: 'ERROR', color: '\x1b[31m' },
  60: { label: 'FATAL', color: '\x1b[35m' },
};

const RESET = '\x1b[0m';
const DIM = '\x1b[90m';

/**
 * Collapses whitespace/newlines and truncates long message text so console logs
 * stay readable and compact without dumping base64 or huge paragraphs.
 */
export function previewText(input: string | null | undefined, maxLen = 80): string {
  if (input === null || input === undefined) return '-';
  const collapsed = String(input).replace(/\s+/g, ' ').trim();
  if (!collapsed) return '-';
  if (collapsed.length <= maxLen) return collapsed;
  return `${collapsed.slice(0, Math.max(0, maxLen - 3))}...`;
}

function formatLocalTimestamp(epochMs?: number): string {
  const d = typeof epochMs === 'number' ? new Date(epochMs) : new Date();
  const timePart = d.toLocaleTimeString('id-ID', {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const msPart = String(d.getMilliseconds()).padStart(3, '0');
  return `${timePart.replace(/\./g, ':')}.${msPart}`;
}

function formatFieldValue(key: string, value: unknown): string {
  if (key === 'err' && value && typeof value === 'object') {
    const errMsg = (value as { message?: unknown }).message;
    return typeof errMsg === 'string' && errMsg ? errMsg : JSON.stringify(value);
  }
  if (typeof value === 'string') {
    return value.includes(' ') ? JSON.stringify(value) : value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  return JSON.stringify(value);
}

/**
 * Zero-worker synchronous formatter for development mode.
 * Avoids spawning a separate `pino-pretty` Worker thread (~25-35 MB extra RAM)
 * and renders readable `[TAG]` narrative lines with concise `key=value` context.
 */
const inlineDevStream: pino.DestinationStream = {
  write(chunk: string): void {
    try {
      const obj = JSON.parse(chunk) as Record<string, unknown>;
      const ts = formatLocalTimestamp(typeof obj.time === 'number' ? obj.time : undefined);
      const levelNum = typeof obj.level === 'number' ? obj.level : 30;
      const lvl = LEVEL_NAMES[levelNum] ?? { label: 'INFO ', color: '\x1b[32m' };
      const msg = typeof obj.msg === 'string' ? obj.msg : '';
      const hasBracketTag = msg.startsWith('[');

      const pairs: string[] = [];
      for (const [k, v] of Object.entries(obj)) {
        if (
          k === 'level' ||
          k === 'time' ||
          k === 'pid' ||
          k === 'hostname' ||
          k === 'msg' ||
          v === undefined ||
          v === null
        ) {
          continue;
        }
        if (k === 'module' && hasBracketTag) {
          continue;
        }
        pairs.push(`${k}=${formatFieldValue(k, v)}`);
      }

      const metaStr = pairs.length > 0 ? ` ${DIM}| ${pairs.join(' ')}${RESET}` : '';
      process.stdout.write(`${DIM}[${ts}]${RESET} ${lvl.color}${lvl.label}${RESET}: ${msg}${metaStr}\n`);
    } catch {
      process.stdout.write(chunk);
    }
  },
};

export const logger =
  env.NODE_ENV === 'test'
    ? pino({ level: 'silent' })
    : env.NODE_ENV === 'development'
      ? pino({ level: env.LOG_LEVEL }, inlineDevStream)
      : pino({ level: env.LOG_LEVEL });

export function createChildLogger(bindings: Record<string, unknown>) {
  return logger.child(bindings);
}
