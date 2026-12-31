import { cpus, freemem, loadavg, platform, totalmem } from 'node:os';
import { env } from '../config/env.ts';

export interface RamSample {
  timestamp: string;
  rssMb: number;
  heapUsedMb: number;
  heapTotalMb: number;
  activeSessions: number;
}

export interface ProcessMemoryMetrics {
  rssBytes: number;
  rssMb: number;
  heapUsedBytes: number;
  heapUsedMb: number;
  heapTotalBytes: number;
  heapTotalMb: number;
  externalMb: number;
  arrayBuffersMb: number;
  avgRssMbPerActiveSession: number | null;
  maxEngineRamMb: number;
  engineBudgetPercent: number;
  engineHeadroomMb: number;
  lowMemoryMode: boolean;
}

export interface HostMemoryMetrics {
  totalMb: number;
  usedMb: number;
  freeMb: number;
  usedPercent: number;
}

export interface CpuMetrics {
  cores: number;
  loadAvg1m: number;
  loadAvg5m: number;
}

export interface SystemMetricsSnapshot {
  processMemory: ProcessMemoryMetrics;
  hostMemory: HostMemoryMetrics;
  cpu: CpuMetrics;
  uptimeSeconds: number;
  bunVersion: string;
  platform: string;
  ramHistory: RamSample[];
}

const MAX_SAMPLES = 36;
const SAMPLE_INTERVAL_MS = 5000;

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function bytesToMb(bytes: number): number {
  return round2(bytes / 1024 / 1024);
}

export class MetricsCollector {
  private readonly samples: RamSample[] = [];
  private activeSessionsProvider: () => number = () => 0;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor() {
    this.start();
  }

  private start(): void {
    if (this.timer) return;

    this.timer = setInterval(() => {
      let activeSessions = 0;
      try {
        activeSessions = this.activeSessionsProvider();
      } catch {
        activeSessions = 0;
      }
      this.recordSample(activeSessions);
    }, SAMPLE_INTERVAL_MS);

    this.timer.unref?.();
  }

  setActiveSessionsProvider(fn: () => number): void {
    this.activeSessionsProvider = fn;
  }

  recordSample(activeSessions: number): RamSample {
    const mem = process.memoryUsage();
    const sample: RamSample = {
      timestamp: new Date().toISOString(),
      rssMb: bytesToMb(mem.rss),
      heapUsedMb: bytesToMb(mem.heapUsed),
      heapTotalMb: bytesToMb(mem.heapTotal),
      activeSessions: Math.max(0, Math.floor(activeSessions)),
    };

    this.samples.push(sample);
    if (this.samples.length > MAX_SAMPLES) {
      this.samples.splice(0, this.samples.length - MAX_SAMPLES);
    }

    return sample;
  }

  getSnapshot(activeSessions: number): SystemMetricsSnapshot {
    const safeActive = Math.max(0, Math.floor(activeSessions));

    if (this.samples.length === 0) {
      this.recordSample(safeActive);
    }

    const mem = process.memoryUsage();
    const rssMb = bytesToMb(mem.rss);
    const maxEngineRamMb = env.MAX_ENGINE_RAM_MB;
    const engineBudgetPercent = round2(Math.min(100, (rssMb / Math.max(1, maxEngineRamMb)) * 100));
    const engineHeadroomMb = round2(Math.max(0, maxEngineRamMb - rssMb));

    const totalBytes = totalmem();
    const freeBytes = freemem();
    const usedBytes = Math.max(0, totalBytes - freeBytes);

    const [load1 = 0, load5 = 0] = loadavg();

    return {
      processMemory: {
        rssBytes: mem.rss,
        rssMb,
        heapUsedBytes: mem.heapUsed,
        heapUsedMb: bytesToMb(mem.heapUsed),
        heapTotalBytes: mem.heapTotal,
        heapTotalMb: bytesToMb(mem.heapTotal),
        externalMb: bytesToMb(mem.external),
        arrayBuffersMb: bytesToMb(mem.arrayBuffers),
        avgRssMbPerActiveSession: safeActive > 0 ? round2(rssMb / safeActive) : null,
        maxEngineRamMb,
        engineBudgetPercent,
        engineHeadroomMb,
        lowMemoryMode: env.WA_LOW_MEMORY_MODE,
      },
      hostMemory: {
        totalMb: bytesToMb(totalBytes),
        usedMb: bytesToMb(usedBytes),
        freeMb: bytesToMb(freeBytes),
        usedPercent: totalBytes > 0 ? round2((usedBytes / totalBytes) * 100) : 0,
      },
      cpu: {
        cores: cpus().length,
        loadAvg1m: round2(load1),
        loadAvg5m: round2(load5),
      },
      uptimeSeconds: Math.floor(process.uptime()),
      bunVersion: typeof Bun !== 'undefined' ? Bun.version : process.version,
      platform: platform(),
      ramHistory: [...this.samples],
    };
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}

export const metricsCollector = new MetricsCollector();
