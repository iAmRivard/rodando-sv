import type { ClientMetric } from '../shared/contracts.js';
import type { Logger } from './logger.js';

export const ENTRY_OCCUPANCY_BUCKETS = ['1', '2-3', '4-8', '9+'] as const;
export const SESSION_SPEED_BUCKETS = ['<50%', '50-80%', '>80%'] as const;

export type EntryOccupancyBucket = (typeof ENTRY_OCCUPANCY_BUCKETS)[number];
export type SessionSpeedBucket = (typeof SESSION_SPEED_BUCKETS)[number];
export type SessionDevice = ClientMetric['device'];

export type ActivityMetric =
  | 'joins'
  | 'resumes'
  | 'disconnects'
  | 'roomCreated'
  | 'inviteJoinSuccess'
  | 'inviteJoinFailure'
  | 'playlistJoined'
  | 'playlistLeft'
  | 'socialSignals'
  | 'socialRejected'
  | 'racesStarted'
  | 'raceFinishes'
  | 'raceDnfs'
  | 'correctionsBounds'
  | 'correctionsSpeed'
  | 'correctionsDisplacement'
  | 'correctionsInvalid'
  | 'guideAdded'
  | 'guideRemoved'
  | 'guideGreetings';

export interface ClientMetricAggregate {
  name: ClientMetric['name'];
  device: ClientMetric['device'];
  bucket: ClientMetric['bucket'] | null;
  milestone: Extract<ClientMetric, { name: 'session-depth' }>['milestone'] | null;
  entryOccupancy: EntryOccupancyBucket | null;
  count: number;
}

export interface SessionSpeedAggregate {
  device: SessionDevice;
  bucket: SessionSpeedBucket;
  count: number;
}

export interface ActivityAggregate {
  joins: number;
  resumes: number;
  disconnects: number;
  roomCreated: number;
  inviteJoinSuccess: number;
  inviteJoinFailure: number;
  playlistJoined: number;
  playlistLeft: number;
  socialSignals: number;
  socialRejected: number;
  racesStarted: number;
  raceFinishes: number;
  raceDnfs: number;
  correctionsBounds: number;
  correctionsSpeed: number;
  correctionsDisplacement: number;
  correctionsInvalid: number;
  guideAdded: number;
  guideRemoved: number;
  guideGreetings: number;
}

export interface OperationalAggregate {
  rooms: number;
  players: number;
  reservedSessions: number;
  occupancyMinimum: number;
  occupancyMaximum: number;
  occupancyAverage: number;
}

const EMPTY_ACTIVITY: ActivityAggregate = {
  joins: 0,
  resumes: 0,
  disconnects: 0,
  roomCreated: 0,
  inviteJoinSuccess: 0,
  inviteJoinFailure: 0,
  playlistJoined: 0,
  playlistLeft: 0,
  socialSignals: 0,
  socialRejected: 0,
  racesStarted: 0,
  raceFinishes: 0,
  raceDnfs: 0,
  correctionsBounds: 0,
  correctionsSpeed: 0,
  correctionsDisplacement: 0,
  correctionsInvalid: 0,
  guideAdded: 0,
  guideRemoved: 0,
  guideGreetings: 0,
};

export function entryOccupancyBucket(playerCount: number): EntryOccupancyBucket {
  const normalizedCount = Number.isFinite(playerCount)
    ? Math.max(1, Math.floor(playerCount))
    : 1;
  if (normalizedCount === 1) return '1';
  if (normalizedCount <= 3) return '2-3';
  if (normalizedCount <= 8) return '4-8';
  return '9+';
}

export function sessionSpeedBucket(
  maximumSpeedMetersPerSecond: number,
  configuredMaximumSpeedMetersPerSecond: number,
): SessionSpeedBucket {
  const maximum = Number.isFinite(maximumSpeedMetersPerSecond)
    ? Math.max(0, maximumSpeedMetersPerSecond)
    : 0;
  const configuredMaximum =
    Number.isFinite(configuredMaximumSpeedMetersPerSecond) &&
    configuredMaximumSpeedMetersPerSecond > 0
      ? configuredMaximumSpeedMetersPerSecond
      : Number.POSITIVE_INFINITY;
  const ratio = maximum / configuredMaximum;
  if (ratio < 0.5) return '<50%';
  if (ratio <= 0.8) return '50-80%';
  return '>80%';
}

function supportsEntryOccupancy(metric: ClientMetric): boolean {
  return metric.name === 'map-ready' || metric.name === 'session-depth';
}

export function clientMetricKey(
  metric: ClientMetric,
  entryOccupancy?: EntryOccupancyBucket,
): string {
  const milestone = metric.name === 'session-depth' ? metric.milestone : '';
  const occupancy = supportsEntryOccupancy(metric) ? entryOccupancy ?? '' : '';
  return `${metric.name}|${metric.device}|${metric.bucket ?? ''}|${milestone}|${occupancy}`;
}

export function clientMetricDeduplicationKey(metric: ClientMetric): string {
  return metric.name === 'session-depth'
    ? `${metric.name}|${metric.milestone}`
    : metric.name;
}

function increment(map: Map<string, number>, key: string): void {
  map.set(key, (map.get(key) ?? 0) + 1);
}

export class AnonymousMetrics {
  private readonly lifetimeClient = new Map<string, number>();
  private readonly windowClient = new Map<string, number>();
  private readonly metricShapes = new Map<
    string,
    { metric: ClientMetric; entryOccupancy: EntryOccupancyBucket | null }
  >();
  private readonly lifetimeSessionSpeed = new Map<string, number>();
  private readonly windowSessionSpeed = new Map<string, number>();
  private readonly lifetimeActivity: ActivityAggregate = { ...EMPTY_ACTIVITY };
  private windowActivity: ActivityAggregate = { ...EMPTY_ACTIVITY };
  private tickLagMaximumMs = 0;
  private windowStartedAt: number;

  constructor(now: number) {
    this.windowStartedAt = now;
  }

  recordClient(metric: ClientMetric, entryOccupancy?: EntryOccupancyBucket): void {
    const normalizedOccupancy = supportsEntryOccupancy(metric)
      ? entryOccupancy ?? null
      : null;
    const key = clientMetricKey(metric, normalizedOccupancy ?? undefined);
    this.metricShapes.set(key, { metric, entryOccupancy: normalizedOccupancy });
    increment(this.lifetimeClient, key);
    increment(this.windowClient, key);
  }

  recordSessionMaximumSpeed(
    device: SessionDevice,
    maximumSpeedMetersPerSecond: number,
    configuredMaximumSpeedMetersPerSecond: number,
  ): SessionSpeedBucket {
    const bucket = sessionSpeedBucket(
      maximumSpeedMetersPerSecond,
      configuredMaximumSpeedMetersPerSecond,
    );
    const key = `${device}|${bucket}`;
    increment(this.lifetimeSessionSpeed, key);
    increment(this.windowSessionSpeed, key);
    return bucket;
  }

  recordActivity(metric: ActivityMetric): void {
    this.lifetimeActivity[metric] += 1;
    this.windowActivity[metric] += 1;
  }

  observeTickLag(lagMs: number): void {
    if (Number.isFinite(lagMs)) {
      this.tickLagMaximumMs = Math.max(this.tickLagMaximumMs, Math.max(0, lagMs));
    }
  }

  getClientAggregates(): ClientMetricAggregate[] {
    return this.toClientAggregates(this.lifetimeClient);
  }

  getSessionSpeedAggregates(): SessionSpeedAggregate[] {
    return this.toSessionSpeedAggregates(this.lifetimeSessionSpeed);
  }

  getActivity(): ActivityAggregate {
    return { ...this.lifetimeActivity };
  }

  flushIfDue(
    now: number,
    logger: Logger,
    operational: OperationalAggregate,
    intervalMs = 60_000,
  ): boolean {
    if (now - this.windowStartedAt < intervalMs) return false;
    logger.info('server_aggregate', {
      windowMs: Math.max(0, now - this.windowStartedAt),
      activity: { ...this.windowActivity },
      clientMetrics: this.toClientAggregates(this.windowClient),
      sessionMaximumSpeed: this.toSessionSpeedAggregates(this.windowSessionSpeed),
      ...operational,
      rssBytes: process.memoryUsage().rss,
      tickLagMaximumMs: Math.round(this.tickLagMaximumMs),
    });
    this.windowStartedAt = now;
    this.windowClient.clear();
    this.windowSessionSpeed.clear();
    this.windowActivity = { ...EMPTY_ACTIVITY };
    this.tickLagMaximumMs = 0;
    return true;
  }

  private toClientAggregates(source: Map<string, number>): ClientMetricAggregate[] {
    return [...source.entries()]
      .map(([key, count]) => {
        const { metric, entryOccupancy } = this.metricShapes.get(key)!;
        return {
          name: metric.name,
          device: metric.device,
          bucket: metric.bucket ?? null,
          milestone: metric.name === 'session-depth' ? metric.milestone : null,
          entryOccupancy,
          count,
        };
      })
      .sort((left, right) =>
        `${left.name}|${left.device}|${left.bucket ?? ''}|${left.milestone ?? ''}|${left.entryOccupancy ?? ''}`.localeCompare(
          `${right.name}|${right.device}|${right.bucket ?? ''}|${right.milestone ?? ''}|${right.entryOccupancy ?? ''}`,
        ),
      );
  }

  private toSessionSpeedAggregates(source: Map<string, number>): SessionSpeedAggregate[] {
    return [...source.entries()]
      .map(([key, count]) => {
        const [device, bucket] = key.split('|') as [SessionDevice, SessionSpeedBucket];
        return { device, bucket, count };
      })
      .sort((left, right) => {
        const deviceOrder = left.device.localeCompare(right.device);
        if (deviceOrder !== 0) return deviceOrder;
        return (
          SESSION_SPEED_BUCKETS.indexOf(left.bucket) -
          SESSION_SPEED_BUCKETS.indexOf(right.bucket)
        );
      });
  }
}
