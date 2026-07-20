import type { ClientMetric } from '../shared/contracts.js';
import type { Logger } from './logger.js';

export const ENTRY_OCCUPANCY_BUCKETS = ['1', '2-3', '4-8', '9+'] as const;
export const SESSION_SPEED_BUCKETS = ['<50%', '50-80%', '>80%'] as const;
export const FREE_ROAM_BEST_STREAK_BUCKETS = [
  '0',
  '1-4',
  '5-9',
  '10-24',
  '25+',
] as const;

export type EntryOccupancyBucket = (typeof ENTRY_OCCUPANCY_BUCKETS)[number];
export type SessionSpeedBucket = (typeof SESSION_SPEED_BUCKETS)[number];
export type SessionDevice = ClientMetric['device'];
export type FreeRoamBestStreakBucket =
  (typeof FREE_ROAM_BEST_STREAK_BUCKETS)[number];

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
  | 'guideGreetings'
  | 'freeRoamSpawned'
  | 'freeRoamExpired'
  | 'freeRoamCommonCollected'
  | 'freeRoamRareCollected'
  | 'freeRoamStreak5'
  | 'freeRoamStreak10'
  | 'freeRoamStreak25'
  | 'freeRoamSessions'
  | 'freeRoamFirstCollects';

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

export interface FreeRoamBestStreakAggregate {
  bucket: FreeRoamBestStreakBucket;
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
  freeRoamSpawned: number;
  freeRoamExpired: number;
  freeRoamCommonCollected: number;
  freeRoamRareCollected: number;
  freeRoamStreak5: number;
  freeRoamStreak10: number;
  freeRoamStreak25: number;
  freeRoamSessions: number;
  freeRoamFirstCollects: number;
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
  freeRoamSpawned: 0,
  freeRoamExpired: 0,
  freeRoamCommonCollected: 0,
  freeRoamRareCollected: 0,
  freeRoamStreak5: 0,
  freeRoamStreak10: 0,
  freeRoamStreak25: 0,
  freeRoamSessions: 0,
  freeRoamFirstCollects: 0,
};

export function freeRoamBestStreakBucket(bestStreak: number): FreeRoamBestStreakBucket {
  const normalized = Number.isFinite(bestStreak) ? Math.max(0, Math.floor(bestStreak)) : 0;
  if (normalized === 0) return '0';
  if (normalized <= 4) return '1-4';
  if (normalized <= 9) return '5-9';
  if (normalized <= 24) return '10-24';
  return '25+';
}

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
  private readonly lifetimeFreeRoamBestStreak = new Map<FreeRoamBestStreakBucket, number>();
  private readonly windowFreeRoamBestStreak = new Map<FreeRoamBestStreakBucket, number>();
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

  recordActivity(metric: ActivityMetric, count = 1): void {
    const incrementBy = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
    this.lifetimeActivity[metric] += incrementBy;
    this.windowActivity[metric] += incrementBy;
  }

  recordFreeRoamBestStreak(bestStreak: number): FreeRoamBestStreakBucket {
    const bucket = freeRoamBestStreakBucket(bestStreak);
    this.lifetimeFreeRoamBestStreak.set(
      bucket,
      (this.lifetimeFreeRoamBestStreak.get(bucket) ?? 0) + 1,
    );
    this.windowFreeRoamBestStreak.set(
      bucket,
      (this.windowFreeRoamBestStreak.get(bucket) ?? 0) + 1,
    );
    return bucket;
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

  getFreeRoamBestStreakAggregates(): FreeRoamBestStreakAggregate[] {
    return this.toFreeRoamBestStreakAggregates(this.lifetimeFreeRoamBestStreak);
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
      freeRoamBestStreak: this.toFreeRoamBestStreakAggregates(
        this.windowFreeRoamBestStreak,
      ),
      ...operational,
      rssBytes: process.memoryUsage().rss,
      tickLagMaximumMs: Math.round(this.tickLagMaximumMs),
    });
    this.windowStartedAt = now;
    this.windowClient.clear();
    this.windowSessionSpeed.clear();
    this.windowFreeRoamBestStreak.clear();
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

  private toFreeRoamBestStreakAggregates(
    source: Map<FreeRoamBestStreakBucket, number>,
  ): FreeRoamBestStreakAggregate[] {
    return [...source.entries()]
      .map(([bucket, count]) => ({ bucket, count }))
      .sort(
        (left, right) =>
          FREE_ROAM_BEST_STREAK_BUCKETS.indexOf(left.bucket) -
          FREE_ROAM_BEST_STREAK_BUCKETS.indexOf(right.bucket),
      );
  }
}
