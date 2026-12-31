import { Hono } from 'hono';
import { z } from 'zod';
import { env } from '../config/env.ts';
import { getSql } from '../db/client.ts';
import { metricsCollector, type SystemMetricsSnapshot } from '../services/metrics.service.ts';
import type {
  CompactMemoryResult,
  ISessionManager,
  SessionStatus,
  SessionSummary,
} from '../types/contracts.ts';
import { logger } from '../utils/logger.ts';
import { fail, ok } from '../utils/response.ts';
import { runCompactGc } from '../whatsapp/session-memory.ts';

export interface DashboardSessionStats {
  total: number;
  connected: number;
  connecting: number;
  qrReady: number;
  pairingReady: number;
  disconnected: number;
  loggedOut: number;
  activeSockets: number;
}

export interface DashboardMessageStats {
  total: number;
  outboundTotal: number;
  inboundTotal: number;
  outbound24h: number;
  inbound24h: number;
  deliveredOrReadTotal: number;
  failedTotal: number;
}

export interface SessionMemorySummaryItem {
  sessionId: string;
  label: string | null;
  status: string;
  isActiveSocket: boolean;
  ramMb: number;
  stateKb: number;
  cachedKeys: number;
  queuedMessages: number;
  percentOfProcessRss: number;
}

export interface SessionMemoryOverview {
  processRssMb: number;
  serverBaselineMb: number;
  sessionsTotalMb: number;
  avgActiveSessionMb: number;
  items: SessionMemorySummaryItem[];
}

export interface DashboardOverview {
  sessions: DashboardSessionStats;
  messages: DashboardMessageStats;
  system: SystemMetricsSnapshot;
  sessionMemory: SessionMemoryOverview;
  dbConnected: boolean;
  timestamp: string;
}

export interface TrafficBucket {
  bucketIso: string;
  label: string;
  outbound: number;
  inbound: number;
  failed: number;
  total: number;
}

export interface MultiSessionTrafficSeries {
  sessionId: string;
  label: string | null;
  total: number;
  values: number[];
}

export interface SessionTrafficTotal {
  sessionId: string;
  label: string | null;
  tenantId: string | null;
  phoneNumber: string | null;
  status: SessionStatus | null;
  outbound: number;
  inbound: number;
  deliveredOrRead: number;
  failed: number;
  total: number;
}

export interface DashboardTraffic {
  range: '24h' | '7d';
  filterSessionId: string | null;
  buckets: TrafficBucket[];
  multiSessionSeries: MultiSessionTrafficSeries[];
  perSessionTotals: SessionTrafficTotal[];
  dbConnected: boolean;
}

const trafficQuerySchema = z.object({
  range: z.enum(['24h', '7d']).default('24h'),
  sessionId: z.string().trim().min(1).max(100).optional(),
});

const MONTH_ABBR = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

interface OverviewAggregateRow {
  total: number | string | null;
  outbound_total: number | string | null;
  inbound_total: number | string | null;
  outbound_24h: number | string | null;
  inbound_24h: number | string | null;
  delivered_or_read_total: number | string | null;
  failed_total: number | string | null;
}

interface TrafficBucketRow {
  bucket_iso: string;
  session_id: string;
  direction: string;
  total: number | string | null;
  failed: number | string | null;
}

interface SessionTotalRow {
  session_id: string;
  outbound: number | string | null;
  inbound: number | string | null;
  delivered_or_read: number | string | null;
  failed: number | string | null;
  total: number | string | null;
}

function toInt(value: unknown): number {
  const num = Number(value);
  return Number.isFinite(num) ? Math.trunc(num) : 0;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function buildEmptyBuckets(range: '24h' | '7d', now: Date): TrafficBucket[] {
  const buckets: TrafficBucket[] = [];

  if (range === '24h') {
    const end = new Date(now.getTime());
    end.setUTCMinutes(0, 0, 0);

    for (let i = 23; i >= 0; i--) {
      const dt = new Date(end.getTime() - i * 3_600_000);
      buckets.push({
        bucketIso: dt.toISOString(),
        label: `${String(dt.getUTCHours()).padStart(2, '0')}:00`,
        outbound: 0,
        inbound: 0,
        failed: 0,
        total: 0,
      });
    }
    return buckets;
  }

  const end = new Date(now.getTime());
  end.setUTCHours(0, 0, 0, 0);

  for (let i = 6; i >= 0; i--) {
    const dt = new Date(end.getTime() - i * 86_400_000);
    buckets.push({
      bucketIso: dt.toISOString(),
      label: `${String(dt.getUTCDate()).padStart(2, '0')} ${MONTH_ABBR[dt.getUTCMonth()]}`,
      outbound: 0,
      inbound: 0,
      failed: 0,
      total: 0,
    });
  }

  return buckets;
}

function countSessionStatuses(
  sessions: SessionSummary[],
  activeSockets: number,
): DashboardSessionStats {
  const stats: DashboardSessionStats = {
    total: sessions.length,
    connected: 0,
    connecting: 0,
    qrReady: 0,
    pairingReady: 0,
    disconnected: 0,
    loggedOut: 0,
    activeSockets,
  };

  for (const session of sessions) {
    switch (session.status) {
      case 'CONNECTED':
        stats.connected += 1;
        break;
      case 'CONNECTING':
      case 'INITIALIZING':
        stats.connecting += 1;
        break;
      case 'QR_READY':
        stats.qrReady += 1;
        break;
      case 'PAIRING_CODE_READY':
        stats.pairingReady += 1;
        break;
      case 'DISCONNECTED':
        stats.disconnected += 1;
        break;
      case 'LOGGED_OUT':
        stats.loggedOut += 1;
        break;
    }
  }

  return stats;
}

async function queryBucketRows(
  range: '24h' | '7d',
  windowStartIso: string,
  filterSessionId?: string,
): Promise<TrafficBucketRow[]> {
  const sql = getSql();

  if (range === '24h') {
    if (filterSessionId) {
      return sql<TrafficBucketRow[]>`
        SELECT
          to_char(date_trunc('hour', created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD"T"HH24:00:00.000"Z"') AS bucket_iso,
          session_id,
          direction,
          COUNT(*)::int AS total,
          COUNT(*) FILTER (WHERE status IN ('FAILED', 'ERROR'))::int AS failed
        FROM wa_messages
        WHERE created_at >= ${windowStartIso}::timestamptz
          AND session_id = ${filterSessionId}
        GROUP BY bucket_iso, session_id, direction
      `;
    }

    return sql<TrafficBucketRow[]>`
      SELECT
        to_char(date_trunc('hour', created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD"T"HH24:00:00.000"Z"') AS bucket_iso,
        session_id,
        direction,
        COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE status IN ('FAILED', 'ERROR'))::int AS failed
      FROM wa_messages
      WHERE created_at >= ${windowStartIso}::timestamptz
      GROUP BY bucket_iso, session_id, direction
    `;
  }

  if (filterSessionId) {
    return sql<TrafficBucketRow[]>`
      SELECT
        to_char(date_trunc('day', created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD"T"00:00:00.000"Z"') AS bucket_iso,
        session_id,
        direction,
        COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE status IN ('FAILED', 'ERROR'))::int AS failed
      FROM wa_messages
      WHERE created_at >= ${windowStartIso}::timestamptz
        AND session_id = ${filterSessionId}
      GROUP BY bucket_iso, session_id, direction
    `;
  }

  return sql<TrafficBucketRow[]>`
    SELECT
      to_char(date_trunc('day', created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD"T"00:00:00.000"Z"') AS bucket_iso,
      session_id,
      direction,
      COUNT(*)::int AS total,
      COUNT(*) FILTER (WHERE status IN ('FAILED', 'ERROR'))::int AS failed
    FROM wa_messages
    WHERE created_at >= ${windowStartIso}::timestamptz
    GROUP BY bucket_iso, session_id, direction
  `;
}

async function queryPerSessionTotals(filterSessionId?: string): Promise<SessionTotalRow[]> {
  const sql = getSql();

  if (filterSessionId) {
    return sql<SessionTotalRow[]>`
      SELECT
        session_id,
        COUNT(*) FILTER (WHERE direction = 'outbound')::int AS outbound,
        COUNT(*) FILTER (WHERE direction = 'inbound')::int AS inbound,
        COUNT(*) FILTER (WHERE status IN ('DELIVERY_ACK', 'READ', 'PLAYED'))::int AS delivered_or_read,
        COUNT(*) FILTER (WHERE status IN ('FAILED', 'ERROR'))::int AS failed,
        COUNT(*)::int AS total
      FROM wa_messages
      WHERE session_id = ${filterSessionId}
      GROUP BY session_id
    `;
  }

  return sql<SessionTotalRow[]>`
    SELECT
      session_id,
      COUNT(*) FILTER (WHERE direction = 'outbound')::int AS outbound,
      COUNT(*) FILTER (WHERE direction = 'inbound')::int AS inbound,
      COUNT(*) FILTER (WHERE status IN ('DELIVERY_ACK', 'READ', 'PLAYED'))::int AS delivered_or_read,
      COUNT(*) FILTER (WHERE status IN ('FAILED', 'ERROR'))::int AS failed,
      COUNT(*)::int AS total
    FROM wa_messages
    GROUP BY session_id
  `;
}

export function createDashboardApiRoutes(sessionManager: ISessionManager) {
  metricsCollector.setActiveSessionsProvider(() => sessionManager.getActiveCount());

  const app = new Hono();

  app.get('/overview', async (c) => {
    let dbConnected = true;
    let sessions: SessionSummary[] = [];

    try {
      sessions = await sessionManager.listSessions();
    } catch (err) {
      dbConnected = false;
      logger.warn({ err }, 'Dashboard overview failed to list sessions');
    }

    const activeSockets = sessionManager.getActiveCount();
    const sessionStats = countSessionStatuses(sessions, activeSockets);

    let messageStats: DashboardMessageStats = {
      total: 0,
      outboundTotal: 0,
      inboundTotal: 0,
      outbound24h: 0,
      inbound24h: 0,
      deliveredOrReadTotal: 0,
      failedTotal: 0,
    };

    try {
      const sql = getSql();
      const [row] = await sql<OverviewAggregateRow[]>`
        SELECT
          COUNT(*)::int AS total,
          COUNT(*) FILTER (WHERE direction = 'outbound')::int AS outbound_total,
          COUNT(*) FILTER (WHERE direction = 'inbound')::int AS inbound_total,
          COUNT(*) FILTER (WHERE direction = 'outbound' AND created_at >= NOW() - INTERVAL '24 hours')::int AS outbound_24h,
          COUNT(*) FILTER (WHERE direction = 'inbound' AND created_at >= NOW() - INTERVAL '24 hours')::int AS inbound_24h,
          COUNT(*) FILTER (WHERE status IN ('DELIVERY_ACK', 'READ', 'PLAYED'))::int AS delivered_or_read_total,
          COUNT(*) FILTER (WHERE status IN ('FAILED', 'ERROR'))::int AS failed_total
        FROM wa_messages
      `;

      if (row) {
        messageStats = {
          total: toInt(row.total),
          outboundTotal: toInt(row.outbound_total),
          inboundTotal: toInt(row.inbound_total),
          outbound24h: toInt(row.outbound_24h),
          inbound24h: toInt(row.inbound_24h),
          deliveredOrReadTotal: toInt(row.delivered_or_read_total),
          failedTotal: toInt(row.failed_total),
        };
      }
    } catch (err) {
      dbConnected = false;
      logger.warn({ err }, 'Dashboard overview failed to aggregate messages');
    }

    const system = metricsCollector.getSnapshot(activeSockets);

    const memoryItems: SessionMemorySummaryItem[] = sessions
      .map((s) => {
        const mem = s.memory ?? {
          isActiveSocket: false,
          ramMb: 0,
          stateKb: 0,
          cachedKeys: 0,
          queuedMessages: 0,
          percentOfProcessRss: 0,
        };
        return {
          sessionId: s.sessionId,
          label: s.label,
          status: s.status,
          isActiveSocket: Boolean(mem.isActiveSocket),
          ramMb: round2(Number(mem.ramMb) || 0),
          stateKb: round2(Number(mem.stateKb) || 0),
          cachedKeys: toInt(mem.cachedKeys),
          queuedMessages: toInt(mem.queuedMessages),
          percentOfProcessRss: round2(Number(mem.percentOfProcessRss) || 0),
        };
      })
      .sort(
        (a, b) =>
          b.ramMb - a.ramMb ||
          Number(b.isActiveSocket) - Number(a.isActiveSocket) ||
          a.sessionId.localeCompare(b.sessionId),
      );

    const processRssMb = system.processMemory.rssMb;
    const sessionsTotalMb = round2(memoryItems.reduce((sum, item) => sum + item.ramMb, 0));
    const serverBaselineMb = round2(Math.max(0, processRssMb - sessionsTotalMb));
    const activeMemoryCount = memoryItems.filter((item) => item.isActiveSocket).length;
    const avgActiveSessionMb =
      activeMemoryCount > 0 ? round2(sessionsTotalMb / activeMemoryCount) : 0;

    const sessionMemory: SessionMemoryOverview = {
      processRssMb,
      serverBaselineMb,
      sessionsTotalMb,
      avgActiveSessionMb,
      items: memoryItems,
    };

    const overview: DashboardOverview = {
      sessions: sessionStats,
      messages: messageStats,
      system,
      sessionMemory,
      dbConnected,
      timestamp: new Date().toISOString(),
    };

    return ok(c, overview, 200);
  });

  app.get('/traffic', async (c) => {
    const parsed = trafficQuerySchema.safeParse({
      range: c.req.query('range'),
      sessionId: c.req.query('sessionId'),
    });

    if (!parsed.success) {
      return fail(c, 'VALIDATION_ERROR', 'Invalid query parameters', 400, parsed.error.flatten());
    }

    const { range, sessionId: filterSessionId } = parsed.data;
    const buckets = buildEmptyBuckets(range, new Date());
    const bucketIndex = new Map<string, number>();
    for (let i = 0; i < buckets.length; i++) {
      bucketIndex.set(buckets[i].bucketIso, i);
    }

    let dbConnected = true;
    let sessions: SessionSummary[] = [];

    try {
      sessions = await sessionManager.listSessions();
    } catch (err) {
      dbConnected = false;
      logger.warn({ err }, 'Dashboard traffic failed to list sessions');
    }

    const sessionMetaMap = new Map<string, SessionSummary>();
    const totalsMap = new Map<string, SessionTrafficTotal>();

    for (const session of sessions) {
      sessionMetaMap.set(session.sessionId, session);
      if (!filterSessionId || session.sessionId === filterSessionId) {
        totalsMap.set(session.sessionId, {
          sessionId: session.sessionId,
          label: session.label,
          tenantId: session.tenantId,
          phoneNumber: session.phoneNumber,
          status: session.status,
          outbound: 0,
          inbound: 0,
          deliveredOrRead: 0,
          failed: 0,
          total: 0,
        });
      }
    }

    let multiSessionSeries: MultiSessionTrafficSeries[] = [];

    try {
      const windowStartIso = buckets[0].bucketIso;
      const [bucketRows, sessionTotalRows] = await Promise.all([
        queryBucketRows(range, windowStartIso, filterSessionId),
        queryPerSessionTotals(filterSessionId),
      ]);

      const seriesMap = new Map<string, { total: number; values: number[] }>();

      for (const row of bucketRows) {
        const idx = bucketIndex.get(row.bucket_iso);
        if (idx === undefined) continue;

        const rowTotal = toInt(row.total);
        const rowFailed = toInt(row.failed);
        const bucket = buckets[idx];

        if (row.direction === 'outbound') {
          bucket.outbound += rowTotal;
        } else if (row.direction === 'inbound') {
          bucket.inbound += rowTotal;
        }
        bucket.failed += rowFailed;
        bucket.total += rowTotal;

        let entry = seriesMap.get(row.session_id);
        if (!entry) {
          entry = { total: 0, values: new Array<number>(buckets.length).fill(0) };
          seriesMap.set(row.session_id, entry);
        }
        entry.total += rowTotal;
        entry.values[idx] += rowTotal;
      }

      multiSessionSeries = Array.from(seriesMap.entries())
        .sort((a, b) => b[1].total - a[1].total || a[0].localeCompare(b[0]))
        .slice(0, 8)
        .map(([sessionId, entry]) => ({
          sessionId,
          label: sessionMetaMap.get(sessionId)?.label ?? null,
          total: entry.total,
          values: entry.values,
        }));

      for (const row of sessionTotalRows) {
        const existing = totalsMap.get(row.session_id);
        const outbound = toInt(row.outbound);
        const inbound = toInt(row.inbound);
        const deliveredOrRead = toInt(row.delivered_or_read);
        const failed = toInt(row.failed);
        const total = toInt(row.total);

        if (existing) {
          existing.outbound = outbound;
          existing.inbound = inbound;
          existing.deliveredOrRead = deliveredOrRead;
          existing.failed = failed;
          existing.total = total;
        } else {
          const meta = sessionMetaMap.get(row.session_id);
          totalsMap.set(row.session_id, {
            sessionId: row.session_id,
            label: meta?.label ?? null,
            tenantId: meta?.tenantId ?? null,
            phoneNumber: meta?.phoneNumber ?? null,
            status: meta?.status ?? null,
            outbound,
            inbound,
            deliveredOrRead,
            failed,
            total,
          });
        }
      }
    } catch (err) {
      dbConnected = false;
      logger.warn({ err }, 'Dashboard traffic failed to query message metrics');
    }

    const perSessionTotals = Array.from(totalsMap.values()).sort(
      (a, b) => b.total - a.total || a.sessionId.localeCompare(b.sessionId),
    );

    const payload: DashboardTraffic = {
      range,
      filterSessionId: filterSessionId ?? null,
      buckets,
      multiSessionSeries,
      perSessionTotals,
      dbConnected,
    };

    return ok(c, payload, 200);
  });

  app.post('/gc', (c) => {
    let result: CompactMemoryResult;

    if (typeof sessionManager.compactMemoryNow === 'function') {
      result = sessionManager.compactMemoryNow();
    } else {
      const beforeRssMb = round2(process.memoryUsage().rss / 1024 / 1024);
      runCompactGc(true);
      const afterRssMb = round2(process.memoryUsage().rss / 1024 / 1024);
      result = {
        beforeRssMb,
        afterRssMb,
        freedMb: round2(Math.max(0, beforeRssMb - afterRssMb)),
        flushedCaches: 0,
        maxEngineRamMb: env.MAX_ENGINE_RAM_MB,
      };
    }

    return ok(c, result, 200);
  });

  return app;
}
