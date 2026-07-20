import { describe, expect, it } from 'vitest';
import { loadServerConfig } from '../../server/config.js';
import {
  FREE_ROAM_CAPTURE_RADIUS_METERS,
  FREE_ROAM_HUMAN_CLEARANCE_METERS,
  FREE_ROAM_MAX_PICKUPS,
  FREE_ROAM_MAX_SPAWN_DISTANCE_METERS,
  FREE_ROAM_MIN_PICKUPS,
  FREE_ROAM_MIN_SPAWN_DISTANCE_METERS,
  FREE_ROAM_PICKUP_SEPARATION_METERS,
  FREE_ROAM_RETENTION_RADIUS_METERS,
  FreeRoamManager,
  distanceToFreeRoamSegmentMeters,
  freeRoamAuraTier,
  freeRoamMinimumCoveragePerHuman,
  freeRoamTargetPickupCount,
  type FreeRoamHuman,
} from '../../server/free-roam.js';
import { distanceMeters, isWithinWorld, moveCoordinate } from '../../shared/geo.js';

const ORIGIN: [number, number] = [-89.19, 13.7];

function human(
  playerId: string,
  overrides: Partial<FreeRoamHuman> = {},
): FreeRoamHuman {
  return {
    playerId,
    actorType: 'human',
    nickname: `Jugador ${playerId}`,
    longitude: ORIGIN[0],
    latitude: ORIGIN[1],
    subscribedToPlaylist: false,
    ...overrides,
  };
}

function sequenceRandom(values: readonly number[]): () => number {
  let index = 0;
  return () => values[index++ % values.length]!;
}

function idFactory(prefix = 'pickup'): () => string {
  let sequence = 0;
  return () => `${prefix}-${++sequence}`;
}

function overlappingManager(options: {
  now?: () => number;
  rare?: boolean;
  refillIntervalMs?: number;
  pickupTtlMs?: number;
  streakWindowMs?: number;
} = {}): FreeRoamManager {
  return new FreeRoamManager({
    enabled: true,
    now: options.now,
    random: sequenceRandom([0, 0, options.rare ? 0.95 : 0]),
    pickupIdFactory: idFactory(),
    refillIntervalMs: options.refillIntervalMs ?? 0,
    pickupTtlMs: options.pickupTtlMs,
    streakWindowMs: options.streakWindowMs,
    minSpawnDistanceMeters: 100,
    maxSpawnDistanceMeters: 100,
    pickupSeparationMeters: 0,
    humanClearanceMeters: 0,
  });
}

function crossingSegment(): [[number, number], [number, number]] {
  return [ORIGIN, moveCoordinate(ORIGIN, 0, 150)];
}

describe('Racha SV deterministic generation', () => {
  it('uses the bounded 24 + 8 per extra human density and fixed aura tiers', () => {
    expect([0, 1, 2, 3, 10, 100].map(freeRoamTargetPickupCount)).toEqual([
      0,
      FREE_ROAM_MIN_PICKUPS,
      32,
      40,
      FREE_ROAM_MAX_PICKUPS,
      FREE_ROAM_MAX_PICKUPS,
    ]);
    expect([0, 4, 5, 9, 10, 24, 25, 100].map(freeRoamAuraTier)).toEqual([
      0,
      0,
      5,
      5,
      10,
      10,
      25,
      25,
    ]);
  });

  it('generates inside national bounds with the configured distance, clearance and separation', () => {
    const manager = new FreeRoamManager({
      enabled: true,
      now: () => 0,
      random: () => 0,
      pickupIdFactory: idFactory('bounded'),
    });
    const explorer = human('edge', {
      longitude: -87.600_01,
      latitude: 14.549_99,
    });
    manager.registerPlayer(explorer.playerId, explorer.nickname, 0);

    const result = manager.tick([explorer], 0);
    const pickups = manager.getState(explorer.playerId, 0).pickups;

    expect(result?.spawnedPickupCount).toBe(FREE_ROAM_MIN_PICKUPS);
    expect(pickups).toHaveLength(FREE_ROAM_MIN_PICKUPS);
    for (const pickup of pickups) {
      expect(isWithinWorld(pickup.longitude, pickup.latitude)).toBe(true);
      const distance = distanceMeters(
        [pickup.longitude, pickup.latitude],
        [explorer.longitude, explorer.latitude],
      );
      expect(distance).toBeGreaterThanOrEqual(FREE_ROAM_MIN_SPAWN_DISTANCE_METERS - 0.01);
      expect(distance).toBeLessThanOrEqual(FREE_ROAM_MAX_SPAWN_DISTANCE_METERS + 0.01);
      expect(distance).toBeGreaterThanOrEqual(FREE_ROAM_HUMAN_CLEARANCE_METERS);
    }
    for (let left = 0; left < pickups.length; left += 1) {
      for (let right = left + 1; right < pickups.length; right += 1) {
        expect(
          distanceMeters(
            [pickups[left]!.longitude, pickups[left]!.latitude],
            [pickups[right]!.longitude, pickups[right]!.latitude],
          ),
        ).toBeGreaterThanOrEqual(FREE_ROAM_PICKUP_SEPARATION_METERS - 0.01);
      }
    }
  });

  it('makes common and rare rarity deterministic at the ten-percent boundary', () => {
    const common = overlappingManager();
    const rare = overlappingManager({ rare: true });
    const explorer = human('p1');
    for (const manager of [common, rare]) {
      manager.registerPlayer(explorer.playerId, explorer.nickname, 0);
      manager.tick([explorer], 0);
    }

    expect(new Set(common.getState('p1', 0).pickups.map((pickup) => pickup.kind))).toEqual(
      new Set(['common']),
    );
    expect(new Set(rare.getState('p1', 0).pickups.map((pickup) => pickup.kind))).toEqual(
      new Set(['rare']),
    );
    expect(rare.getState('p1', 0).pickups.every((pickup) => pickup.value === 3)).toBe(true);
  });

  it('expires pickups at TTL without refilling before the configured interval', () => {
    let now = 0;
    const manager = overlappingManager({
      now: () => now,
      pickupTtlMs: 1_000,
      refillIntervalMs: 10_000,
    });
    const explorer = human('p1');
    manager.registerPlayer('p1', explorer.nickname, now);
    manager.tick([explorer], now);
    const pickupIds = manager.getState('p1', now).pickups.map((pickup) => pickup.pickupId);

    now = 999;
    expect(manager.tick([explorer], now)).toBeNull();
    now = 1_000;
    const expired = manager.tick([explorer], now);

    expect(expired?.expiredPickupCount).toBe(FREE_ROAM_MIN_PICKUPS);
    expect(expired?.spawnedPickupCount).toBe(0);
    expect(expired?.delta.removedPickupIds.sort()).toEqual(pickupIds.sort());
    expect(manager.pickupCount).toBe(0);
  });

  it('rebalances stale coverage after a player moves 700 meters', () => {
    const manager = new FreeRoamManager({
      enabled: true,
      random: () => 0,
      pickupIdFactory: idFactory('moving'),
    });
    const explorer = human('p1');
    manager.registerPlayer(explorer.playerId, explorer.nickname, 0);
    manager.tick([explorer], 0);
    const previousIds = new Set(
      manager.getState(explorer.playerId, 0).pickups.map((pickup) => pickup.pickupId),
    );
    const movedCoordinate = moveCoordinate(ORIGIN, 90, 700);
    const movedExplorer = human('p1', {
      longitude: movedCoordinate[0],
      latitude: movedCoordinate[1],
    });

    const rebalanced = manager.tick([movedExplorer], 1_000);
    const current = manager.getState(explorer.playerId, 1_000).pickups;

    expect(rebalanced?.delta.removedPickupIds).toHaveLength(FREE_ROAM_MIN_PICKUPS);
    expect(rebalanced?.spawnedPickupCount).toBe(FREE_ROAM_MIN_PICKUPS);
    expect(current).toHaveLength(FREE_ROAM_MIN_PICKUPS);
    expect(current.every((pickup) => !previousIds.has(pickup.pickupId))).toBe(true);
    expect(
      current.every(
        (pickup) => {
          const distance = distanceMeters(
            [pickup.longitude, pickup.latitude],
            movedCoordinate,
          );
          return (
            distance >= FREE_ROAM_MIN_SPAWN_DISTANCE_METERS - 0.01 &&
            distance <= FREE_ROAM_MAX_SPAWN_DISTANCE_METERS + 0.01 &&
            distance <= FREE_ROAM_RETENTION_RADIUS_METERS
          );
        },
      ),
    ).toBe(true);
  });

  it('gives a newly arrived distant human the least-covered refill', () => {
    const manager = new FreeRoamManager({
      enabled: true,
      random: () => 0,
      pickupIdFactory: idFactory('coverage'),
    });
    const first = human('p1');
    manager.registerPlayer(first.playerId, first.nickname, 0);
    manager.tick([first], 0);
    const distantCoordinate = moveCoordinate(ORIGIN, 90, 700);
    const distant = human('p2', {
      longitude: distantCoordinate[0],
      latitude: distantCoordinate[1],
    });
    manager.registerPlayer(distant.playerId, distant.nickname, 1_000);

    const refill = manager.tick([first, distant], 1_000);
    const pickups = manager.getState(distant.playerId, 1_000).pickups;
    const distantCoverage = pickups.filter(
      (pickup) =>
        distanceMeters(
          [pickup.longitude, pickup.latitude],
          distantCoordinate,
        ) <= FREE_ROAM_RETENTION_RADIUS_METERS,
    );

    expect(refill?.spawnedPickupCount).toBe(16);
    expect(refill?.delta.removedPickupIds).toHaveLength(8);
    expect(pickups).toHaveLength(32);
    expect(distantCoverage).toHaveLength(16);
  });

  it('redistributes a full target when two previously overlapping humans separate', () => {
    const manager = new FreeRoamManager({
      enabled: true,
      random: () => 0,
      pickupIdFactory: idFactory('separated'),
    });
    const first = human('p1');
    const second = human('p2');
    manager.registerPlayer(first.playerId, first.nickname, 0);
    manager.registerPlayer(second.playerId, second.nickname, 0);
    manager.tick([first, second], 0);
    const distantCoordinate = moveCoordinate(ORIGIN, 90, 700);
    const movedSecond = human('p2', {
      longitude: distantCoordinate[0],
      latitude: distantCoordinate[1],
    });

    const rebalanced = manager.tick([first, movedSecond], 1_000);
    const pickups = manager.getState(null, 1_000).pickups;
    const minimumCoverage = freeRoamMinimumCoveragePerHuman(32, 2);
    const coverage = [first, movedSecond].map(
      (entry) =>
        pickups.filter(
          (pickup) =>
            distanceMeters(
              [pickup.longitude, pickup.latitude],
              [entry.longitude, entry.latitude],
            ) <= FREE_ROAM_RETENTION_RADIUS_METERS,
        ).length,
    );

    expect(rebalanced?.delta.removedPickupIds).toHaveLength(16);
    expect(rebalanced?.spawnedPickupCount).toBe(16);
    expect(pickups).toHaveLength(32);
    expect(coverage).toEqual([minimumCoverage, minimumCoverage]);
  });

  it('reserves coverage for an eleventh distant human at the 96-pickup cap', () => {
    const manager = new FreeRoamManager({
      enabled: true,
      random: () => 0,
      pickupIdFactory: idFactory('capacity'),
    });
    const originalHumans = Array.from({ length: 10 }, (_, index) => human(`p${index + 1}`));
    for (const entry of originalHumans) {
      manager.registerPlayer(entry.playerId, entry.nickname, 0);
    }
    manager.tick(originalHumans, 0);
    expect(manager.pickupCount).toBe(FREE_ROAM_MAX_PICKUPS);

    const distantCoordinate = moveCoordinate(ORIGIN, 90, 700);
    const eleventh = human('p11', {
      longitude: distantCoordinate[0],
      latitude: distantCoordinate[1],
    });
    manager.registerPlayer(eleventh.playerId, eleventh.nickname, 1_000);
    const humans = [...originalHumans, eleventh];

    const rebalanced = manager.tick(humans, 1_000);
    const pickups = manager.getState(null, 1_000).pickups;
    const minimumCoverage = freeRoamMinimumCoveragePerHuman(
      FREE_ROAM_MAX_PICKUPS,
      humans.length,
    );
    const coverage = humans.map(
      (entry) =>
        pickups.filter(
          (pickup) =>
            distanceMeters(
              [pickup.longitude, pickup.latitude],
              [entry.longitude, entry.latitude],
            ) <= FREE_ROAM_RETENTION_RADIUS_METERS,
        ).length,
    );

    expect(rebalanced?.delta.removedPickupIds).toHaveLength(minimumCoverage);
    expect(rebalanced?.spawnedPickupCount).toBe(minimumCoverage);
    expect(pickups).toHaveLength(FREE_ROAM_MAX_PICKUPS);
    expect(coverage.every((count) => count >= minimumCoverage)).toBe(true);
    expect(coverage.at(-1)).toBe(minimumCoverage);
  });
});

describe('Racha SV capture and session standings', () => {
  it('captures only the first intersected pickup from one movement segment', () => {
    const manager = overlappingManager();
    const explorer = human('p1');
    manager.registerPlayer('p1', explorer.nickname, 0);
    manager.tick([explorer], 0);
    const initialPickups = manager.getState('p1', 0).pickups;
    const before: [number, number] = [
      initialPickups[1]!.longitude,
      initialPickups[1]!.latitude,
    ];
    const after: [number, number] = [
      initialPickups[0]!.longitude,
      initialPickups[0]!.latitude,
    ];

    expect(
      distanceToFreeRoamSegmentMeters(
        before,
        before,
        after,
      ),
    ).toBeLessThan(FREE_ROAM_CAPTURE_RADIUS_METERS);
    const first = manager.captureFirst('p1', before, after, true, 10);

    expect(first?.award.pickupId).toBe('pickup-2');
    expect(first?.delta.removedPickupIds).toEqual(['pickup-2']);
    expect(manager.pickupCount).toBe(FREE_ROAM_MIN_PICKUPS - 1);

    const second = manager.captureFirst('p1', before, after, true, 11);
    expect(second?.award.pickupId).toBe('pickup-1');
    expect(second?.delta.removedPickupIds).toEqual(['pickup-1']);
  });

  it('expires streaks, emits tier milestones once and ranks by validated best streak', () => {
    const manager = overlappingManager({ streakWindowMs: 8_000 });
    const firstHuman = human('p1');
    const secondHuman = human('p2');
    const humans = [firstHuman, secondHuman];
    manager.registerPlayer('p1', firstHuman.nickname, 0);
    manager.registerPlayer('p2', secondHuman.nickname, 1);
    manager.tick(humans, 2);
    const [before, after] = crossingSegment();
    const milestones: Array<5 | 10 | 25> = [];

    for (let streak = 1; streak <= 25; streak += 1) {
      const now = 10 + streak;
      const capture = manager.captureFirst('p1', before, after, true, now);
      expect(capture?.award.currentStreak).toBe(streak);
      if (capture?.award.milestone) milestones.push(capture.award.milestone);
      manager.tick(humans, now);
    }
    for (let streak = 1; streak <= 10; streak += 1) {
      const now = 100 + streak;
      const capture = manager.captureFirst('p2', before, after, true, now);
      expect(capture?.award.currentStreak).toBe(streak);
      manager.tick(humans, now);
    }

    expect(milestones).toEqual([5, 10, 25]);
    let state = manager.getState('p1', 111);
    expect(state.self).toMatchObject({
      currentStreak: 25,
      bestStreak: 25,
      auraTier: 25,
      position: 1,
    });
    expect(state.standings.map((standing) => standing.playerId)).toEqual(['p1', 'p2']);

    const expiresAt = state.self!.expiresAt!;
    manager.tick(humans, expiresAt);
    state = manager.getState('p1', expiresAt);
    expect(state.self).toMatchObject({
      currentStreak: 0,
      bestStreak: 25,
      auraTier: 0,
      position: 1,
      expiresAt: null,
    });
  });

  it('breaks equal-best ties by achievement time, then by deterministic join order', () => {
    const manager = overlappingManager();
    const earlierJoin = human('p1');
    const earlierBest = human('p2');
    const sameTimeFirstJoin = human('p3');
    const sameTimeSecondJoin = human('p4');
    const humans = [earlierJoin, earlierBest, sameTimeFirstJoin, sameTimeSecondJoin];
    humans.forEach((entry, index) => {
      manager.registerPlayer(entry.playerId, entry.nickname, index);
    });
    manager.tick(humans, 4);
    const [before, after] = crossingSegment();

    expect(manager.captureFirst('p2', before, after, true, 10)).not.toBeNull();
    manager.tick(humans, 10);
    expect(manager.captureFirst('p1', before, after, true, 20)).not.toBeNull();
    manager.tick(humans, 20);
    expect(manager.captureFirst('p3', before, after, true, 30)).not.toBeNull();
    manager.tick(humans, 30);
    expect(manager.captureFirst('p4', before, after, true, 30)).not.toBeNull();

    const standings = manager.getState(null, 30).standings;
    expect(standings.map((standing) => standing.playerId)).toEqual([
      'p2',
      'p1',
      'p3',
      'p4',
    ]);
    expect(standings.map((standing) => standing.position)).toEqual([1, 2, 3, 4]);
  });

  it('excludes playlist players from generation and capture without erasing their best', () => {
    const manager = overlappingManager();
    const explorer = human('p1');
    manager.registerPlayer('p1', explorer.nickname, 0);
    manager.tick([explorer], 0);
    const [before, after] = crossingSegment();
    expect(manager.captureFirst('p1', before, after, true, 10)).not.toBeNull();

    const subscribed = { ...explorer, subscribedToPlaylist: true };
    expect(manager.captureFirst('p1', before, after, false, 11)).toBeNull();
    const closed = manager.closeStreak('p1', 11);
    expect(closed).not.toBeNull();
    manager.tick([subscribed], 11);

    expect(manager.pickupCount).toBe(0);
    expect(manager.getState('p1', 11).self).toMatchObject({
      currentStreak: 0,
      bestStreak: 1,
      auraTier: 0,
    });
  });
});

describe('Racha SV feature flag', () => {
  it('is inert and exposes an empty disabled state when switched off', () => {
    const manager = new FreeRoamManager({ enabled: false });
    const explorer = human('p1');
    const [before, after] = crossingSegment();

    expect(manager.registerPlayer('p1', explorer.nickname, 0)).toBeNull();
    expect(manager.tick([explorer], 0)).toBeNull();
    expect(manager.captureFirst('p1', before, after, true, 0)).toBeNull();
    expect(manager.getState('p1', 0)).toEqual({
      enabled: false,
      revision: 0,
      serverTime: 0,
      streakWindowMs: 8_000,
      pickups: [],
      standings: [],
      self: null,
    });
    expect(manager.pickupCount).toBe(0);
    expect(manager.playerCount).toBe(0);
  });

  it('parses the deployment flag conservatively', () => {
    expect(loadServerConfig({ FREE_ROAM_COLLECTIBLES_ENABLED: 'true' }).freeRoamCollectiblesEnabled)
      .toBe(true);
    expect(loadServerConfig({ FREE_ROAM_COLLECTIBLES_ENABLED: '1' }).freeRoamCollectiblesEnabled)
      .toBe(true);
    expect(loadServerConfig({ FREE_ROAM_COLLECTIBLES_ENABLED: 'off' }).freeRoamCollectiblesEnabled)
      .toBe(false);
    expect(loadServerConfig({}).freeRoamCollectiblesEnabled).toBe(false);
  });
});
