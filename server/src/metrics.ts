import fs from "node:fs";
import path from "node:path";
import type { Metrics } from "./parsers";

// One recorded poll of one server. Raw samples cover one poll interval each;
// downsampled points cover a whole bucket and remember how much of that
// bucket was actually observed (coveredMs) and how much of it was offline
// (offlineMs), so uptime math stays honest after averaging.
export interface MetricSample {
  at: number;
  online: boolean;
  cpu: number | null;
  memory: number | null;
  disk: number | null;
  load: number | null;
  rxRate: number | null;
  txRate: number | null;
  coveredMs: number;
  offlineMs: number;
}

export type HistoryRange = "1h" | "6h" | "24h" | "7d" | "30d";

export const HISTORY_RANGE_MS: Record<HistoryRange, number> = {
  "1h": 60 * 60 * 1000,
  "6h": 6 * 60 * 60 * 1000,
  "24h": 24 * 60 * 60 * 1000,
  "7d": 7 * 24 * 60 * 60 * 1000,
  "30d": 30 * 24 * 60 * 60 * 1000,
};

export function isHistoryRange(value: string): value is HistoryRange {
  return Object.prototype.hasOwnProperty.call(HISTORY_RANGE_MS, value);
}

// Retention tiers: raw samples for a day, 5-minute averages for a week,
// hourly averages for a month. At the default one-minute poll that is
// roughly 1440 + 1728 + 552 points per server, a few hundred KB of JSON.
const RAW_RETENTION_MS = HISTORY_RANGE_MS["24h"];
const FIVE_MINUTE_RETENTION_MS = HISTORY_RANGE_MS["7d"];
const HOURLY_RETENTION_MS = HISTORY_RANGE_MS["30d"];
const FIVE_MINUTES_MS = 5 * 60 * 1000;
const ONE_HOUR_MS = 60 * 60 * 1000;

function onlineMs(sample: MetricSample): number {
  return Math.max(0, sample.coveredMs - sample.offlineMs);
}

function weightedAverage(
  samples: MetricSample[],
  pick: (sample: MetricSample) => number | null,
): number | null {
  let total = 0;
  let weight = 0;
  for (const sample of samples) {
    const value = pick(sample);
    if (value === null || !sample.online) continue;
    // Weight by observed online time so a 5-minute average and a raw sample
    // contribute proportionally when they merge into an hourly bucket.
    const sampleWeight = Math.max(onlineMs(sample), 1);
    total += value * sampleWeight;
    weight += sampleWeight;
  }
  return weight > 0 ? total / weight : null;
}

function aggregateBucket(bucketStart: number, samples: MetricSample[]): MetricSample {
  const coveredMs = samples.reduce((sum, sample) => sum + sample.coveredMs, 0);
  const offlineMs = samples.reduce((sum, sample) => sum + sample.offlineMs, 0);
  // A bucket with any observed online time keeps its averaged metrics; the
  // offline part survives in offlineMs instead of being averaged into a
  // number. Only a fully offline bucket becomes an offline gap marker.
  const online = coveredMs - offlineMs > 0;
  return {
    at: bucketStart,
    online,
    cpu: online ? weightedAverage(samples, (s) => s.cpu) : null,
    memory: online ? weightedAverage(samples, (s) => s.memory) : null,
    disk: online ? weightedAverage(samples, (s) => s.disk) : null,
    load: online ? weightedAverage(samples, (s) => s.load) : null,
    rxRate: online ? weightedAverage(samples, (s) => s.rxRate) : null,
    txRate: online ? weightedAverage(samples, (s) => s.txRate) : null,
    coveredMs,
    offlineMs,
  };
}

// Applies the retention tiers relative to `now`. Pure and idempotent:
// compacting already-compacted points returns the same points, which the
// recorder relies on because it compacts on every poll.
export function compactSamples(samples: MetricSample[], now: number): MetricSample[] {
  const raw: MetricSample[] = [];
  const fiveMinuteBuckets = new Map<number, MetricSample[]>();
  const hourlyBuckets = new Map<number, MetricSample[]>();

  for (const sample of samples) {
    const age = now - sample.at;
    if (age <= RAW_RETENTION_MS) {
      raw.push(sample);
    } else if (age <= FIVE_MINUTE_RETENTION_MS) {
      const bucket = Math.floor(sample.at / FIVE_MINUTES_MS) * FIVE_MINUTES_MS;
      const group = fiveMinuteBuckets.get(bucket) ?? [];
      group.push(sample);
      fiveMinuteBuckets.set(bucket, group);
    } else if (age <= HOURLY_RETENTION_MS) {
      const bucket = Math.floor(sample.at / ONE_HOUR_MS) * ONE_HOUR_MS;
      const group = hourlyBuckets.get(bucket) ?? [];
      group.push(sample);
      hourlyBuckets.set(bucket, group);
    }
    // Older than 30 days: dropped.
  }

  const compacted = [
    ...[...hourlyBuckets.entries()].map(([bucket, group]) =>
      group.length === 1 && group[0].at === bucket ? group[0] : aggregateBucket(bucket, group),
    ),
    ...[...fiveMinuteBuckets.entries()].map(([bucket, group]) =>
      group.length === 1 && group[0].at === bucket ? group[0] : aggregateBucket(bucket, group),
    ),
    ...raw,
  ];
  compacted.sort((a, b) => a.at - b.at);
  return compacted;
}

export interface MetricSummary {
  min: number;
  avg: number;
  max: number;
}

export interface DowntimePeriod {
  from: number;
  to: number;
}

export interface HistorySummary {
  points: MetricSample[];
  summary: {
    cpu: MetricSummary | null;
    memory: MetricSummary | null;
    disk: MetricSummary | null;
  };
  uptimePercent: number | null;
  downtime: DowntimePeriod[];
}

function summarizeMetric(
  points: MetricSample[],
  pick: (sample: MetricSample) => number | null,
): MetricSummary | null {
  const values = points
    .filter((point) => point.online)
    .map(pick)
    .filter((value): value is number => value !== null);
  if (values.length === 0) return null;
  return {
    min: Math.min(...values),
    avg: weightedAverage(points, pick) ?? 0,
    max: Math.max(...values),
  };
}

// Downtime segments from the points themselves. Raw offline samples are
// exact to one poll interval; inside an averaged bucket the offline share
// is placed at the bucket start, so old periods are approximate.
function downtimePeriods(
  samples: MetricSample[],
  from: number,
  to: number,
  pollMs: number,
): DowntimePeriod[] {
  const segments: DowntimePeriod[] = [];
  for (const sample of samples) {
    if (sample.offlineMs <= 0) continue;
    const start = sample.at;
    const end = sample.online
      ? sample.at + sample.offlineMs
      : sample.at + Math.max(sample.coveredMs, pollMs);
    if (end <= from || start >= to) continue;
    segments.push({ from: Math.max(start, from), to: Math.min(end, to) });
  }
  segments.sort((a, b) => a.from - b.from);
  const merged: DowntimePeriod[] = [];
  for (const segment of segments) {
    const last = merged[merged.length - 1];
    // Consecutive offline polls touch end-to-start up to scheduling jitter;
    // a single online sample between two outages leaves a full poll gap,
    // which must not merge them into one period.
    if (last && segment.from - last.to <= pollMs / 2) {
      last.to = Math.max(last.to, segment.to);
    } else {
      merged.push({ ...segment });
    }
  }
  return merged.filter((period) => period.to > period.from);
}

export function summarizeHistory(
  samples: MetricSample[],
  from: number,
  to: number,
  pollMs: number,
): HistorySummary {
  const points = samples.filter((sample) => sample.at >= from && sample.at <= to);
  const coveredMs = points.reduce((sum, point) => sum + point.coveredMs, 0);
  const offlineMs = points.reduce(
    (sum, point) => sum + Math.min(point.offlineMs, point.coveredMs),
    0,
  );
  return {
    points,
    summary: {
      cpu: summarizeMetric(points, (s) => s.cpu),
      memory: summarizeMetric(points, (s) => s.memory),
      disk: summarizeMetric(points, (s) => s.disk),
    },
    // No samples means "unknown", not 0% or 100%.
    uptimePercent: coveredMs > 0 ? ((coveredMs - offlineMs) / coveredMs) * 100 : null,
    downtime: downtimePeriods(samples, from, to, pollMs),
  };
}

function percent(used: number, total: number): number | null {
  if (!total || total <= 0) return null;
  return Math.min(100, Math.max(0, (used / total) * 100));
}

function round(value: number | null, digits = 2): number | null {
  if (value === null) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

interface CounterSnapshot {
  rxBytes: number;
  txBytes: number;
  at: number;
}

const SERVER_ID_PATTERN = /^[A-Za-z0-9-]+$/;

export class MetricsStore {
  private readonly cache = new Map<string, MetricSample[]>();
  // Last network counters per server, for rate deltas. In memory only: the
  // first sample after a restart has no rate, same as the very first sample.
  private readonly counters = new Map<string, CounterSnapshot>();

  constructor(
    private readonly dataDir: string,
    private readonly pollMs: number,
  ) {}

  private fileFor(serverId: string): string {
    if (!SERVER_ID_PATTERN.test(serverId)) {
      throw new Error(`Invalid server id for metrics file: ${serverId}`);
    }
    return path.join(this.dataDir, "metrics", `${serverId}.json`);
  }

  private load(serverId: string): MetricSample[] {
    const cached = this.cache.get(serverId);
    if (cached) return cached;
    let samples: MetricSample[] = [];
    try {
      const parsed = JSON.parse(fs.readFileSync(this.fileFor(serverId), "utf8")) as unknown;
      if (Array.isArray(parsed)) {
        samples = parsed.filter(
          (entry): entry is MetricSample =>
            entry !== null &&
            typeof entry === "object" &&
            typeof (entry as MetricSample).at === "number" &&
            typeof (entry as MetricSample).coveredMs === "number",
        );
        samples.sort((a, b) => a.at - b.at);
      }
    } catch {
      // Missing or corrupt history starts empty; monitoring must never be
      // the reason the dashboard fails to boot or poll.
      samples = [];
    }
    this.cache.set(serverId, samples);
    return samples;
  }

  private save(serverId: string, samples: MetricSample[]): void {
    const filePath = this.fileFor(serverId);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    // Same write-temp-then-rename pattern as the main store.
    const tmpPath = `${filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(samples), { mode: 0o600 });
    fs.renameSync(tmpPath, filePath);
  }

  record(
    serverId: string,
    overview: { status: "online" | "offline"; metrics: Metrics | null },
    now = Date.now(),
  ): void {
    try {
      const metrics = overview.status === "online" ? overview.metrics : null;
      const sample: MetricSample = {
        at: now,
        online: metrics !== null,
        cpu: metrics ? Math.min(100, Math.max(0, metrics.cpuPercent)) : null,
        memory: metrics ? percent(metrics.memoryUsedBytes, metrics.memoryTotalBytes) : null,
        disk: metrics ? percent(metrics.diskUsedBytes, metrics.diskTotalBytes) : null,
        load: metrics ? metrics.load[0] : null,
        rxRate: null,
        txRate: null,
        coveredMs: this.pollMs,
        offlineMs: metrics ? 0 : this.pollMs,
      };

      if (metrics && metrics.networkRxBytes !== null && metrics.networkTxBytes !== null) {
        const previous = this.counters.get(serverId);
        if (previous) {
          const elapsedMs = now - previous.at;
          // A counter going backwards means the interface reset or the
          // machine rebooted; a long gap means Fleetdeck itself was down.
          // Either way the delta would be a lie, so the rate stays empty.
          if (
            elapsedMs > 0 &&
            elapsedMs <= Math.max(this.pollMs * 10, 15 * 60 * 1000) &&
            metrics.networkRxBytes >= previous.rxBytes &&
            metrics.networkTxBytes >= previous.txBytes
          ) {
            sample.rxRate = ((metrics.networkRxBytes - previous.rxBytes) / elapsedMs) * 1000;
            sample.txRate = ((metrics.networkTxBytes - previous.txBytes) / elapsedMs) * 1000;
          }
        }
        this.counters.set(serverId, {
          rxBytes: metrics.networkRxBytes,
          txBytes: metrics.networkTxBytes,
          at: now,
        });
      } else {
        // Offline (or no counters): the next online sample starts fresh
        // instead of averaging traffic across the outage.
        this.counters.delete(serverId);
      }

      const samples = compactSamples([...this.load(serverId), sample], now);
      this.cache.set(serverId, samples);
      this.save(serverId, samples);
    } catch {
      // A full disk or vanished data dir loses this sample, not the poller.
    }
  }

  history(serverId: string, range: HistoryRange, now = Date.now()) {
    const to = now;
    const from = now - HISTORY_RANGE_MS[range];
    const { points, summary, uptimePercent, downtime } = summarizeHistory(
      this.load(serverId),
      from,
      to,
      this.pollMs,
    );
    const shapeSummary = (value: MetricSummary | null) =>
      value
        ? { min: round(value.min), avg: round(value.avg), max: round(value.max) }
        : null;
    return {
      range,
      from: new Date(from).toISOString(),
      to: new Date(to).toISOString(),
      points: points.map((point) => ({
        at: new Date(point.at).toISOString(),
        online: point.online,
        cpu: round(point.cpu),
        memory: round(point.memory),
        disk: round(point.disk),
        load: round(point.load),
        rxRate: round(point.rxRate),
        txRate: round(point.txRate),
      })),
      summary: {
        cpu: shapeSummary(summary.cpu),
        memory: shapeSummary(summary.memory),
        disk: shapeSummary(summary.disk),
      },
      uptimePercent: round(uptimePercent),
      downtime: downtime.map((period) => ({
        from: new Date(period.from).toISOString(),
        to: new Date(period.to).toISOString(),
      })),
    };
  }

  // CPU per minute for the last hour, oldest first. Offline minutes stay
  // null so the fleet card sparkline shows the gap instead of a fake line.
  sparkline(serverId: string, now = Date.now()): Array<number | null> {
    const from = now - ONE_HOUR_MS;
    const buckets = new Map<number, MetricSample[]>();
    for (const sample of this.load(serverId)) {
      if (sample.at < from || sample.at > now) continue;
      const bucket = Math.floor(sample.at / 60000) * 60000;
      const group = buckets.get(bucket) ?? [];
      group.push(sample);
      buckets.set(bucket, group);
    }
    if (buckets.size === 0) return [];
    const firstBucket = Math.min(...buckets.keys());
    const lastBucket = Math.floor(now / 60000) * 60000;
    const values: Array<number | null> = [];
    for (let bucket = firstBucket; bucket <= lastBucket; bucket += 60000) {
      const group = buckets.get(bucket);
      values.push(group ? round(weightedAverage(group, (s) => s.cpu), 1) : null);
    }
    return values.slice(-60);
  }

  remove(serverId: string): void {
    this.cache.delete(serverId);
    this.counters.delete(serverId);
    try {
      fs.rmSync(this.fileFor(serverId), { force: true });
    } catch {
      // Already gone or never recorded; deletion of the server stands.
    }
  }
}
