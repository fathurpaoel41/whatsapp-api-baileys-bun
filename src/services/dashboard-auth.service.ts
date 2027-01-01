import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { type EnvConfig, env } from '../config/env.ts';
import { logger } from '../utils/logger.ts';

export const DASHBOARD_SESSION_COOKIE = 'wa_session';

const BCRYPT_HASH_RE = /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/;

export interface DashboardSessionPayload {
  u: string;
  role: 'admin';
  iat: number;
  exp: number;
}

export interface DashboardSessionInfo {
  token: string;
  username: string;
  role: 'admin';
  expiresAt: string;
  ttlSeconds: number;
}

function safeCompare(a: string, b: string): boolean {
  if (!a || !b) return false;
  const aDigest = createHash('sha256').update(a, 'utf8').digest();
  const bDigest = createHash('sha256').update(b, 'utf8').digest();
  return timingSafeEqual(aDigest, bDigest);
}

function getSigningSecret(config: EnvConfig): Buffer {
  // Bind token signatures to both MASTER_API_KEY and PASSWORD so rotating either invalidates active sessions.
  return createHash('sha256')
    .update(`wa-dashboard-session:${config.MASTER_API_KEY}:${config.PASSWORD}`, 'utf8')
    .digest();
}

export function isValidBcryptHash(hash: string): boolean {
  return BCRYPT_HASH_RE.test(hash.trim());
}

export function isDashboardLoginConfigured(config: EnvConfig = env): boolean {
  return Boolean(config.USERNAME.trim() && config.PASSWORD.trim());
}

export async function verifyDashboardCredentials(
  username: string,
  password: string,
  config: EnvConfig = env,
): Promise<{ ok: true; username: string } | { ok: false; reason: 'NOT_CONFIGURED' | 'INVALID_HASH' | 'INVALID_CREDENTIALS' }> {
  const configuredUser = config.USERNAME.trim();
  const configuredHash = config.PASSWORD.trim();

  if (!configuredUser || !configuredHash) {
    return { ok: false, reason: 'NOT_CONFIGURED' };
  }

  if (!isValidBcryptHash(configuredHash)) {
    logger.error(
      'Dashboard PASSWORD in .env is not a valid bcrypt hash. Note: Bun requires escaping $ as \\$ in .env files.',
    );
    return { ok: false, reason: 'INVALID_HASH' };
  }

  const normalizedInputUser = username.trim().toLowerCase();
  const normalizedConfiguredUser = configuredUser.toLowerCase();
  const usernameMatches = safeCompare(normalizedInputUser, normalizedConfiguredUser);

  let passwordMatches = false;
  try {
    passwordMatches = await Bun.password.verify(password, configuredHash, 'bcrypt');
  } catch (err) {
    logger.error({ err }, 'Failed to verify dashboard bcrypt password');
    return { ok: false, reason: 'INVALID_HASH' };
  }

  if (!usernameMatches || !passwordMatches) {
    return { ok: false, reason: 'INVALID_CREDENTIALS' };
  }

  return { ok: true, username: configuredUser };
}

export function createDashboardSessionToken(
  username: string,
  config: EnvConfig = env,
): DashboardSessionInfo {
  const nowSec = Math.floor(Date.now() / 1000);
  const ttlSeconds = config.SESSION_TTL_SECONDS;
  const exp = nowSec + ttlSeconds;

  const payload: DashboardSessionPayload = {
    u: username,
    role: 'admin',
    iat: nowSec,
    exp,
  };

  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sigB64 = createHmac('sha256', getSigningSecret(config))
    .update(payloadB64, 'utf8')
    .digest('base64url');

  return {
    token: `${payloadB64}.${sigB64}`,
    username,
    role: 'admin',
    expiresAt: new Date(exp * 1000).toISOString(),
    ttlSeconds,
  };
}

export function verifyDashboardSessionToken(
  token: string,
  config: EnvConfig = env,
): DashboardSessionPayload | null {
  if (!token || !isDashboardLoginConfigured(config)) {
    return null;
  }

  const parts = token.trim().split('.');
  if (parts.length !== 2) {
    return null;
  }

  const [payloadB64, providedSig] = parts;
  if (!payloadB64 || !providedSig) {
    return null;
  }

  const expectedSig = createHmac('sha256', getSigningSecret(config))
    .update(payloadB64, 'utf8')
    .digest('base64url');

  if (!safeCompare(providedSig, expectedSig)) {
    return null;
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(payloadB64, 'base64url').toString('utf8'),
    ) as Partial<DashboardSessionPayload>;

    if (
      typeof parsed.u !== 'string' ||
      !parsed.u ||
      parsed.role !== 'admin' ||
      typeof parsed.iat !== 'number' ||
      typeof parsed.exp !== 'number'
    ) {
      return null;
    }

    const nowSec = Math.floor(Date.now() / 1000);
    if (parsed.exp <= nowSec) {
      return null;
    }

    return parsed as DashboardSessionPayload;
  } catch {
    return null;
  }
}

export function isSecureRequest(url: string, forwardedProto?: string | null): boolean {
  const proto = forwardedProto?.split(',')[0]?.trim().toLowerCase();
  if (proto) {
    return proto === 'https';
  }
  try {
    return new URL(url).protocol === 'https:';
  } catch {
    return false;
  }
}
