import type { ClientMetric } from '../shared/contracts.js';
import type { Logger } from './logger.js';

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
  | 'correctionsInvalid';

export interface ClientMetricAggregate {
  name: ClientMetric['name'];
  device: ClientMetric['device'];
  bucket: ClientMetric['bucket'] | null;
  milestone: Extract<ClientMetric, { name: 'session-depth' }>['milestone'] | null;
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
};

export function clientMetricKey(metric: ClientMetric): string {
  const milestone = metric.name === 'session-depth' ? metric.milestone : '';
  return `${metric.name}|${metric.device}|${metric.bucket ?? ''}|${milestone}`;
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
  private readonly metricShapes = new Map<string, ClientMetric>();
  private readonly lifetimeActivity: ActivityAggregate = { ...EMPTY_ACTIVITY };
  private windowActivity: ActivityAggregate = { ...EMPTY_ACTIVITY };
  private tickLagMaximumMs = 0;
  private windowStartedAt: number;

  constructor(now: number) {
    this.windowStartedAt = now;
  }

  recordClient(metric: ClientMetric): void {
    const key = clientMetricKey(metric);
    this.metricShapes.set(key, metric);
    increment(this.lifetimeClient, key);
    increment(this.windowClient, key);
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
      ...operational,
      rssBytes: process.memoryUsage().rss,
      tickLagMaximumMs: Math.round(this.tickLagMaximumMs),
    });
    this.windowStartedAt = now;
    this.windowClient.clear();
    this.windowActivity = { ...EMPTY_ACTIVITY };
    this.tickLagMaximumMs = 0;
    return true;
  }

  private toClientAggregates(source: Map<string, number>): ClientMetricAggregate[] {
    return [...source.entries()]
      .map(([key, count]) => {
        const metric = this.metricShapes.get(key)!;
        return {
          name: metric.name,
          device: metric.device,
          bucket: metric.bucket ?? null,
          milestone: metric.name === 'session-depth' ? metric.milestone : null,
          count,
        };
      })
      .sort((left, right) =>
        `${left.name}|${left.device}|${left.bucket ?? ''}|${left.milestone ?? ''}`.localeCompare(
          `${right.name}|${right.device}|${right.bucket ?? ''}|${right.milestone ?? ''}`,
        ),
      );
  }
}
