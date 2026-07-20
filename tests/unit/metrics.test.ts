import { describe, expect, it } from 'vitest';
import {
  AnonymousMetrics,
  entryOccupancyBucket,
  freeRoamBestStreakBucket,
  sessionSpeedBucket,
} from '../../server/metrics.js';
import type { Logger } from '../../server/logger.js';

function operationalSnapshot() {
  return {
    rooms: 2,
    players: 5,
    reservedSessions: 1,
    occupancyMinimum: 2,
    occupancyMaximum: 3,
    occupancyAverage: 2.5,
  };
}

describe('anonymous v1.3 metrics', () => {
  it('assigns stable entry-occupancy cohorts', () => {
    expect(entryOccupancyBucket(1)).toBe('1');
    expect(entryOccupancyBucket(2)).toBe('2-3');
    expect(entryOccupancyBucket(3)).toBe('2-3');
    expect(entryOccupancyBucket(4)).toBe('4-8');
    expect(entryOccupancyBucket(8)).toBe('4-8');
    expect(entryOccupancyBucket(9)).toBe('9+');
    expect(entryOccupancyBucket(32)).toBe('9+');
    expect(entryOccupancyBucket(Number.NaN)).toBe('1');
  });

  it('cohorts only map-ready and session-depth while preserving anonymous shapes', () => {
    const metrics = new AnonymousMetrics(0);
    metrics.recordClient({ name: 'map-ready', bucket: '1-3s', device: 'mobile' }, '1');
    metrics.recordClient({ name: 'map-ready', bucket: '1-3s', device: 'mobile' }, '2-3');
    metrics.recordClient({ name: 'session-depth', milestone: '5m', device: 'desktop' }, '4-8');
    metrics.recordClient({ name: 'first-drive', bucket: '<1s', device: 'mobile' }, '1');
    metrics.recordClient({ name: 'first-drive', bucket: '<1s', device: 'mobile' }, '9+');
    metrics.recordClient({ name: 'invite-shared', device: 'desktop' }, '2-3');

    expect(metrics.getClientAggregates()).toEqual(expect.arrayContaining([
      {
        name: 'map-ready',
        device: 'mobile',
        bucket: '1-3s',
        milestone: null,
        entryOccupancy: '1',
        count: 1,
      },
      {
        name: 'map-ready',
        device: 'mobile',
        bucket: '1-3s',
        milestone: null,
        entryOccupancy: '2-3',
        count: 1,
      },
      {
        name: 'session-depth',
        device: 'desktop',
        bucket: null,
        milestone: '5m',
        entryOccupancy: '4-8',
        count: 1,
      },
      {
        name: 'first-drive',
        device: 'mobile',
        bucket: '<1s',
        milestone: null,
        entryOccupancy: null,
        count: 2,
      },
      {
        name: 'invite-shared',
        device: 'desktop',
        bucket: null,
        milestone: null,
        entryOccupancy: null,
        count: 1,
      },
    ]));
    expect(metrics.getClientAggregates()).toHaveLength(5);
  });

  it('buckets maximum session speed at the specified boundaries by device', () => {
    expect(sessionSpeedBucket(18.99, 38)).toBe('<50%');
    expect(sessionSpeedBucket(19, 38)).toBe('50-80%');
    expect(sessionSpeedBucket(30.4, 38)).toBe('50-80%');
    expect(sessionSpeedBucket(30.41, 38)).toBe('>80%');

    const metrics = new AnonymousMetrics(0);
    metrics.recordSessionMaximumSpeed('mobile', 12, 38);
    metrics.recordSessionMaximumSpeed('mobile', 30, 38);
    metrics.recordSessionMaximumSpeed('mobile', 38, 38);
    metrics.recordSessionMaximumSpeed('mobile', 37, 38);
    metrics.recordSessionMaximumSpeed('desktop', 38, 38);

    expect(metrics.getSessionSpeedAggregates()).toEqual([
      { device: 'desktop', bucket: '>80%', count: 1 },
      { device: 'mobile', bucket: '<50%', count: 1 },
      { device: 'mobile', bucket: '50-80%', count: 1 },
      { device: 'mobile', bucket: '>80%', count: 2 },
    ]);
  });

  it('buckets free-roam session bests without retaining player identity', () => {
    expect([0, 1, 4, 5, 9, 10, 24, 25, 80].map(freeRoamBestStreakBucket)).toEqual([
      '0',
      '1-4',
      '1-4',
      '5-9',
      '5-9',
      '10-24',
      '10-24',
      '25+',
      '25+',
    ]);

    const metrics = new AnonymousMetrics(0);
    metrics.recordFreeRoamBestStreak(0);
    metrics.recordFreeRoamBestStreak(7);
    metrics.recordFreeRoamBestStreak(7);
    metrics.recordFreeRoamBestStreak(25);

    expect(metrics.getFreeRoamBestStreakAggregates()).toEqual([
      { bucket: '0', count: 1 },
      { bucket: '5-9', count: 2 },
      { bucket: '25+', count: 1 },
    ]);
  });

  it('logs and resets the 60-second window without resetting lifetime totals', () => {
    const entries: Array<{ message: string; details?: Record<string, unknown> }> = [];
    const logger: Logger = {
      error: () => undefined,
      warn: () => undefined,
      debug: () => undefined,
      info: (message, details) => entries.push({ message, details }),
    };
    const metrics = new AnonymousMetrics(0);
    metrics.recordClient({ name: 'map-ready', bucket: '<1s', device: 'mobile' }, '2-3');
    metrics.recordSessionMaximumSpeed('mobile', 38, 38);
    metrics.recordFreeRoamBestStreak(12);
    metrics.recordActivity('guideAdded');
    metrics.recordActivity('guideRemoved');
    metrics.recordActivity('guideGreetings');
    metrics.recordActivity('freeRoamSessions');
    metrics.recordActivity('freeRoamFirstCollects');

    expect(metrics.flushIfDue(59_999, logger, operationalSnapshot())).toBe(false);
    expect(metrics.flushIfDue(60_000, logger, operationalSnapshot())).toBe(true);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      message: 'server_aggregate',
      details: {
        clientMetrics: [{ entryOccupancy: '2-3', count: 1 }],
        sessionMaximumSpeed: [{ device: 'mobile', bucket: '>80%', count: 1 }],
        freeRoamBestStreak: [{ bucket: '10-24', count: 1 }],
        activity: {
          guideAdded: 1,
          guideRemoved: 1,
          guideGreetings: 1,
          freeRoamSessions: 1,
          freeRoamFirstCollects: 1,
        },
      },
    });

    expect(metrics.flushIfDue(120_000, logger, operationalSnapshot())).toBe(true);
    expect(entries[1]?.details).toMatchObject({
      clientMetrics: [],
      sessionMaximumSpeed: [],
      freeRoamBestStreak: [],
      activity: {
        guideAdded: 0,
        guideRemoved: 0,
        guideGreetings: 0,
        freeRoamSessions: 0,
        freeRoamFirstCollects: 0,
      },
    });
    expect(metrics.getClientAggregates()).toHaveLength(1);
    expect(metrics.getSessionSpeedAggregates()).toEqual([
      { device: 'mobile', bucket: '>80%', count: 1 },
    ]);
    expect(metrics.getFreeRoamBestStreakAggregates()).toEqual([
      { bucket: '10-24', count: 1 },
    ]);
    expect(metrics.getActivity()).toMatchObject({
      guideAdded: 1,
      guideRemoved: 1,
      guideGreetings: 1,
      freeRoamSessions: 1,
      freeRoamFirstCollects: 1,
    });
  });
});
