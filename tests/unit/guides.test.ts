import { describe, expect, it } from 'vitest';
import {
  GUIDE_GLOBAL_LIMIT,
  GuideManager,
  createGuideRoute,
  guideTargetForHumanCount,
  loadGuideRouteCatalog,
  remainingGuideCapacity,
  type GuideHumanPosition,
} from '../../server/guides.js';
import { distanceMeters } from '../../shared/geo.js';

const ORIGIN: [number, number] = [-89.25, 13.7];

function eastRoute(
  id: 'sprint-centro-v1' | 'sprint-escalon-v1' | 'sprint-monumento-v1' =
    'sprint-centro-v1',
  origin = ORIGIN,
  longitudeDelta = 0.02,
) {
  return createGuideRoute(id, id, [origin, [origin[0] + longitudeDelta, origin[1]]]);
}

function human(
  playerId: string,
  longitude = ORIGIN[0],
  latitude = ORIGIN[1],
): GuideHumanPosition {
  return { playerId, longitude, latitude };
}

describe('guide capacity', () => {
  it('targets 3/2/1/0 guides for 1/2/3/4+ humans', () => {
    expect([0, 1, 2, 3, 4, 12].map(guideTargetForHumanCount)).toEqual([0, 3, 2, 1, 0, 0]);
    expect(remainingGuideCapacity(47)).toBe(1);
    expect(remainingGuideCapacity(48)).toBe(0);
    expect(remainingGuideCapacity(60)).toBe(0);
    expect(GUIDE_GLOBAL_LIMIT).toBe(48);
  });

  it('adds the first guide immediately and changes at most one every five seconds', () => {
    let now = 0;
    const manager = new GuideManager({ routes: [eastRoute()], now: () => now });
    const solo = [human('p1')];

    expect(manager.reconcile(solo)).toMatchObject({
      added: [{ playerId: 'guide:torogoz' }],
      removed: [],
    });
    expect(manager.size).toBe(1);
    now = 4_999;
    expect(manager.reconcile(solo).added).toHaveLength(0);
    now = 5_000;
    expect(manager.reconcile(solo).added).toEqual([
      { playerId: 'guide:izalco', routeId: 'sprint-centro-v1' },
    ]);
    now = 10_000;
    expect(manager.reconcile(solo).added[0]?.playerId).toBe('guide:maquilishuat');

    now = 15_000;
    expect(manager.reconcile([human('p1'), human('p2')]).removed).toEqual([
      'guide:maquilishuat',
    ]);
    now = 20_000;
    expect(manager.reconcile([human('p1'), human('p2'), human('p3')]).removed).toEqual([
      'guide:izalco',
    ]);
    now = 25_000;
    expect(
      manager.reconcile([human('p1'), human('p2'), human('p3'), human('p4')]).removed,
    ).toEqual(['guide:torogoz']);
    expect(manager.size).toBe(0);
  });

  it('does not consume the adjustment interval while the global cap blocks an addition', () => {
    let now = 0;
    const manager = new GuideManager({ routes: [eastRoute()], now: () => now });
    expect(manager.reconcile([human('p1')], 0).added).toHaveLength(0);
    now = 10;
    expect(manager.reconcile([human('p1')], 1).added).toHaveLength(1);
  });

  it('honors a per-room allocation reserved by the world coordinator', () => {
    let now = 0;
    const manager = new GuideManager({ routes: [eastRoute()], now: () => now });
    expect(manager.reconcile([human('p1')], 2, now, 2).added).toHaveLength(1);
    now = 5_000;
    expect(manager.reconcile([human('p1')], 1, now, 2).added).toHaveLength(1);
    now = 10_000;
    expect(manager.reconcile([human('p1')], 1, now, 2).added).toHaveLength(0);
    expect(manager.size).toBe(2);
  });
});

describe('guide routes and movement', () => {
  it('loads the three static route GeoJSON files into an injectable catalog', () => {
    const routes = loadGuideRouteCatalog();
    expect(routes.map((route) => route.id)).toEqual([
      'sprint-centro-v1',
      'sprint-escalon-v1',
      'sprint-monumento-v1',
    ]);
    expect(routes.every((route) => route.coordinates.length >= 8)).toBe(true);
  });

  it('chooses the route nearest to a human', () => {
    const centro = eastRoute('sprint-centro-v1', [-89.25, 13.7]);
    const escalon = eastRoute('sprint-escalon-v1', [-89.25, 13.75]);
    const manager = new GuideManager({ routes: [centro, escalon], now: () => 0 });
    const change = manager.reconcile([human('p1', -89.24, 13.7501)]);
    expect(change.added).toEqual([
      { playerId: 'guide:torogoz', routeId: 'sprint-escalon-v1' },
    ]);
  });

  it('separates guide starts by approximately 45 and 90 meters', () => {
    let now = 0;
    const manager = new GuideManager({ routes: [eastRoute()], now: () => now });
    const humans = [human('p1')];
    manager.reconcile(humans);
    now = 5_000;
    manager.reconcile(humans);
    now = 10_000;
    manager.reconcile(humans);

    const [torogoz, izalco, maquilishuat] = manager.snapshots();
    const torogozPosition: [number, number] = [torogoz!.longitude, torogoz!.latitude];
    expect(distanceMeters(torogozPosition, [izalco!.longitude, izalco!.latitude])).toBeCloseTo(
      45,
      0,
    );
    expect(
      distanceMeters(torogozPosition, [maquilishuat!.longitude, maquilishuat!.latitude]),
    ).toBeCloseTo(90, 0);
  });

  it('moves at 5 Hz, preserves identity physics and bounces at route ends', () => {
    let now = 0;
    const shortRoute = eastRoute('sprint-centro-v1', ORIGIN, 0.00045);
    const manager = new GuideManager({ routes: [shortRoute], now: () => now });
    manager.reconcile([human('p1')]);
    const start = manager.snapshots()[0]!;
    expect(start).toMatchObject({
      playerId: 'guide:torogoz',
      nickname: 'Torogoz',
      body: 'torogoz',
      color: 'cielo',
      speed: 21,
      actorType: 'guide',
    });

    now = 199;
    manager.advance();
    expect(manager.snapshots()[0]!.longitude).toBe(start.longitude);
    now = 200;
    manager.advance();
    const afterOneStep = manager.snapshots()[0]!;
    expect(
      distanceMeters(
        [start.longitude, start.latitude],
        [afterOneStep.longitude, afterOneStep.latitude],
      ),
    ).toBeCloseTo(4.2, 1);
    expect(afterOneStep.heading).toBeCloseTo(90, 0);

    now = 3_000;
    manager.advance();
    const afterBounce = manager.snapshots()[0]!;
    expect(afterBounce.longitude).toBeGreaterThan(start.longitude);
    expect(afterBounce.heading).toBeCloseTo(270, 0);
  });
});

describe('guide greetings and cleanup', () => {
  it('offers one private greeting per human while a guide is available', () => {
    const manager = new GuideManager({ routes: [eastRoute()], now: () => 0 });
    const humans = [human('p1'), human('p2')];
    expect(manager.ungreetedHumanIds(humans)).toEqual([]);
    manager.reconcile(humans);
    expect(manager.ungreetedHumanIds(humans)).toEqual(['p1', 'p2']);
    manager.markGreeted('p1');
    expect(manager.hasGreeted('p1')).toBe(true);
    expect(manager.ungreetedHumanIds(humans)).toEqual(['p2']);
    manager.forgetHuman('p1');
    expect(manager.ungreetedHumanIds(humans)).toEqual(['p1', 'p2']);

    manager.markGreeted('p1');
    manager.markGreeted('p2');
    manager.pruneGreetedHumans(new Set(['p2']));
    expect(manager.hasGreeted('p1')).toBe(false);
    expect(manager.hasGreeted('p2')).toBe(true);
  });

  it('clears guide and greeting state when a room is destroyed', () => {
    const manager = new GuideManager({ routes: [eastRoute()], now: () => 0 });
    manager.reconcile([human('p1')]);
    manager.markGreeted('p1');
    expect(manager.clear()).toEqual(['guide:torogoz']);
    expect(manager.size).toBe(0);
    expect(manager.hasGreeted('p1')).toBe(false);
  });
});
