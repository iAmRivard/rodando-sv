import { describe, expect, it } from 'vitest';
import {
  createRaceGrid,
  RaceManager,
  segmentIntersectsRaceGate,
} from '../../server/race.js';
import type { PlayerSnapshot, RaceGate } from '../../shared/contracts.js';
import { distanceMeters, moveCoordinate } from '../../shared/geo.js';
import { RACE_ROUTES, type RaceRouteDefinition } from '../../shared/world.js';

const start: [number, number] = [-89.1908911, 13.6962937];
const gateOne = moveCoordinate(start, 90, 20);
const gateTwo = moveCoordinate(start, 90, 40);
const gates: RaceGate[] = [start, gateOne, gateTwo].map((center, index) => ({
  index,
  center,
  radiusMeters: 8,
}));

function player(playerId: string, coordinate: [number, number] = start): PlayerSnapshot {
  return {
    playerId,
    actorType: 'human',
    nickname: `Piloto ${playerId}`,
    body: 'torogoz',
    color: 'cielo',
    longitude: coordinate[0],
    latitude: coordinate[1],
    heading: 90,
    speed: 0,
    serverTime: 0,
  };
}

function manager(options: ConstructorParameters<typeof RaceManager>[0] = {}): RaceManager {
  return new RaceManager({
    gates,
    timing: { countdownMs: 5_000, timeLimitMs: 90_000, resultsMs: 8_000 },
    gridLockLeadMs: 1_000,
    idFactory: () => 'race-1',
    random: () => 0,
    ...options,
  });
}

function lockAndStart(
  race: RaceManager,
  players: ReadonlyMap<string, PlayerSnapshot>,
  joinedAt = 0,
): void {
  race.advance(joinedAt + 4_000, players);
  race.advance(joinedAt + 5_000, players);
}

describe('ruta relámpago race state', () => {
  it('publishes three valid routes and builds twelve distinct grid positions', () => {
    expect(RACE_ROUTES.map((route) => route.id)).toEqual([
      'sprint-centro-v1',
      'sprint-escalon-v1',
      'sprint-monumento-v1',
    ]);
    expect(RACE_ROUTES.every((route) => route.gates.length === 6)).toBe(true);

    const grid = createRaceGrid(RACE_ROUTES[0]!.gates, 12);
    expect(grid).toHaveLength(12);
    expect(new Set(grid.map(({ longitude, latitude }) => `${longitude},${latitude}`)).size)
      .toBe(12);
    expect(grid.map((placement) => placement.gridPosition)).toEqual(
      Array.from({ length: 12 }, (_, index) => index + 1),
    );
    for (const placement of grid) {
      expect(
        distanceMeters(RACE_ROUTES[0]!.gates[0]!.center, [
          placement.longitude,
          placement.latitude,
        ]),
      ).toBeLessThan(RACE_ROUTES[0]!.gates[0]!.radiusMeters);
    }
  });

  it('starts a shared countdown, locks controls and supports a solo time trial', () => {
    const race = manager();
    const ana = player('ana');
    expect(race.join(ana, 1_000)).toBe('joined');
    expect(race.getState()).toMatchObject({
      status: 'countdown',
      heatCapacity: 12,
      queuedPlayerIds: [],
      startsAt: 6_000,
      gridLocksAt: 5_000,
      roundNumber: 1,
      subscribedPlayerIds: ['ana'],
    });
    expect(race.isControlLocked('ana')).toBe(true);

    lockAndStart(race, new Map([['ana', ana]]), 1_000);
    expect(race.getState().participants[0]).toMatchObject({
      status: 'racing',
      checkpoint: 1,
    });
    race.onPlayerMovement(player('ana', gateOne), 7_000);
    race.onPlayerMovement(player('ana', gateTwo), 8_500);
    expect(race.getState()).toMatchObject({ status: 'results', resultsUntil: 16_500 });
    expect(race.getState().standings).toEqual([
      { playerId: 'ana', nickname: 'Piloto ana', timeMs: 2_500, position: 1 },
    ]);
  });

  it('only advances checkpoints in order', () => {
    const race = manager();
    const ana = player('ana');
    race.join(ana, 0);
    lockAndStart(race, new Map([['ana', ana]]));
    expect(race.onPlayerMovement(player('ana', gateTwo), 5_500)).toBe(false);
    expect(race.getState().participants[0]!.checkpoint).toBe(1);
    race.onPlayerMovement(player('ana', gateOne), 6_000);
    expect(race.getState().participants[0]!.checkpoint).toBe(2);
  });

  it('detects a gate crossed between updates even when both endpoints are outside', () => {
    const beforeGate = moveCoordinate(gateOne, 270, 12);
    const afterGate = moveCoordinate(gateOne, 90, 12);

    expect(segmentIntersectsRaceGate(beforeGate, afterGate, gates[1]!)).toBe(true);
    expect(
      segmentIntersectsRaceGate(beforeGate, beforeGate, gates[1]!),
    ).toBe(false);

    const race = manager();
    const ana = player('ana');
    race.join(ana, 0);
    lockAndStart(race, new Map([['ana', ana]]));

    expect(
      race.onPlayerMovement(player('ana', afterGate), 5_500, beforeGate),
    ).toBe(true);
    expect(race.getState().participants[0]!.checkpoint).toBe(2);
  });

  it('accepts at most the next gate when one segment crosses multiple gates', () => {
    const afterAllGates = moveCoordinate(start, 90, 52);
    const race = manager();
    const ana = player('ana');
    race.join(ana, 0);
    lockAndStart(race, new Map([['ana', ana]]));

    expect(
      race.onPlayerMovement(player('ana', afterAllGates), 5_500, start),
    ).toBe(true);
    expect(race.getState().participants[0]!.checkpoint).toBe(2);
    expect(race.getState().participants[0]!.status).toBe('racing');
  });

  it('does not accept a later gate unless the segment crosses the next one in order', () => {
    const afterGateOne = moveCoordinate(start, 90, 30);
    const afterGateTwo = moveCoordinate(start, 90, 52);
    const race = manager();
    const ana = player('ana');
    race.join(ana, 0);
    lockAndStart(race, new Map([['ana', ana]]));

    expect(
      race.onPlayerMovement(player('ana', afterGateTwo), 5_500, afterGateOne),
    ).toBe(false);
    expect(race.getState().participants[0]!.checkpoint).toBe(1);
  });

  it('accepts a lobby of subscriptions while exposing only twelve racers per heat', () => {
    const race = manager();
    const active = Array.from({ length: 32 }, (_, index) => player(`p${index}`));
    for (const entry of active) expect(race.join(entry, 0)).toBe('joined');
    expect(race.join(player('overflow'), 0)).toBe('full');
    expect(race.getState().participants).toHaveLength(12);
    expect(race.getState().queuedPlayerIds).toEqual(
      Array.from({ length: 20 }, (_, index) => `p${index + 12}`),
    );
    expect(race.getState().subscribedPlayerIds).toHaveLength(32);

    const cutoffRace = manager({ heatCapacity: 3, maxSubscribers: 6 });
    expect(cutoffRace.join(player('early'), 0)).toBe('joined');
    expect(cutoffRace.join(player('before'), 3_999)).toBe('joined');
    expect(cutoffRace.join(player('at-cutoff'), 4_000)).toBe('joined');
    expect(cutoffRace.getState().participants).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ playerId: 'before', status: 'ready' }),
      ]),
    );
    expect(cutoffRace.getState().queuedPlayerIds).toEqual(['at-cutoff']);
  });

  it('gives waiting drivers priority and moves previous racers behind them', () => {
    const race = manager({
      heatCapacity: 12,
      maxSubscribers: 32,
      timing: { countdownMs: 100, timeLimitMs: 100, resultsMs: 100 },
      gridLockLeadMs: 20,
    });
    const players = new Map(
      Array.from({ length: 20 }, (_, index) => {
        const entry = player(`p${index}`);
        return [entry.playerId, entry] as const;
      }),
    );
    for (const entry of players.values()) race.join(entry, 0);
    expect(race.getState().participants.map(({ playerId }) => playerId)).toEqual(
      Array.from({ length: 12 }, (_, index) => `p${index}`),
    );
    expect(race.getState().queuedPlayerIds).toEqual(
      Array.from({ length: 8 }, (_, index) => `p${index + 12}`),
    );

    race.advance(80, players);
    race.advance(100, players);
    race.advance(200, players);
    expect(race.getState().status).toBe('results');
    race.advance(300, players);

    const next = race.getState();
    expect(next.status).toBe('countdown');
    expect(next.participants.slice(0, 8).map(({ playerId }) => playerId)).toEqual(
      Array.from({ length: 8 }, (_, index) => `p${index + 12}`),
    );
    expect(next.queuedPlayerIds).toHaveLength(8);
    expect(new Set(next.queuedPlayerIds)).toEqual(
      new Set(next.subscribedPlayerIds.filter(
        (playerId) => !next.participants.some((participant) => participant.playerId === playerId),
      )),
    );
  });

  it('removes drivers from the persistent playlist and backfills before cutoff', () => {
    const race = manager({ heatCapacity: 2, maxSubscribers: 4 });
    for (let index = 0; index < 4; index += 1) race.join(player(`p${index}`), 0);
    expect(race.getState().queuedPlayerIds).toEqual(['p2', 'p3']);

    expect(race.leave('p0', 1_000)).toBe(true);
    expect(race.getState().participants.map(({ playerId }) => playerId)).toEqual([
      'p1',
      'p2',
    ]);
    expect(race.getState().queuedPlayerIds).toEqual(['p3']);
    expect(race.getState().subscribedPlayerIds).not.toContain('p0');

    expect(race.leave('p3', 2_000)).toBe(true);
    expect(race.getState().queuedPlayerIds).toEqual([]);
    expect(race.getState().subscribedPlayerIds).toEqual(['p1', 'p2']);
  });

  it('restores a queued subscriber into an open grid slot before accepting a newcomer', () => {
    const race = manager({
      heatCapacity: 2,
      maxSubscribers: 3,
      timing: { countdownMs: 100, timeLimitMs: 100, resultsMs: 100 },
      gridLockLeadMs: 20,
    });
    const p0 = player('p0');
    const p1 = player('p1');
    race.join(p0, 0);
    race.join(p1, 80);
    expect(race.getState().queuedPlayerIds).toEqual(['p1']);

    race.advance(80, new Map([['p0', p0]]));
    race.advance(100, new Map([['p0', p0]]));
    race.advance(200, new Map([['p0', p0]]));
    race.advance(300, new Map([['p0', p0]]));
    expect(race.getState()).toMatchObject({
      status: 'countdown',
      participants: [expect.objectContaining({ playerId: 'p0' })],
      queuedPlayerIds: ['p1'],
    });

    expect(race.onPlayerAvailable(p1, 320)).toBe(true);
    expect(race.join(player('p2'), 330)).toBe('joined');
    expect(race.getState().participants.map(({ playerId }) => playerId)).toEqual([
      'p0',
      'p1',
    ]);
    expect(race.getState().queuedPlayerIds).toEqual(['p2']);
  });

  it('keeps a reserved driver in the same heat when disconnection crosses the start', () => {
    const race = manager({
      timing: { countdownMs: 100, timeLimitMs: 100, resultsMs: 100 },
      gridLockLeadMs: 20,
    });
    const ana = player('ana');
    race.join(ana, 0);
    race.advance(80, new Map([['ana', ana]]));
    race.advance(100, new Map(), new Set(['ana']));

    expect(race.getState()).toMatchObject({
      status: 'running',
      participants: [
        expect.objectContaining({
          playerId: 'ana',
          status: 'racing',
          checkpoint: 1,
        }),
      ],
      queuedPlayerIds: [],
    });
    expect(race.onPlayerAvailable(ana, 120)).toBe(false);
    expect(race.getState().participants[0]!.playerId).toBe('ana');

    race.removePlayer('ana', 150);
    expect(race.getState()).toMatchObject({
      status: 'results',
      participants: [expect.objectContaining({ playerId: 'ana', status: 'dnf' })],
      subscribedPlayerIds: [],
    });
  });

  it('leaves a stable grid hole when a driver exits after cutoff', () => {
    const race = manager({ heatCapacity: 3, maxSubscribers: 3 });
    const players = new Map(
      Array.from({ length: 3 }, (_, index) => {
        const entry = player(`p${index}`);
        return [entry.playerId, entry] as const;
      }),
    );
    for (const entry of players.values()) race.join(entry, 0);
    race.advance(4_000, players);
    const locked = race.getState().participants.map((participant) => ({
      playerId: participant.playerId,
      gridPosition: participant.gridPosition,
    }));
    const leaving = locked[1]!.playerId;

    expect(race.leave(leaving, 4_500)).toBe(true);
    const remaining = race.getState().participants.map((participant) => ({
      playerId: participant.playerId,
      gridPosition: participant.gridPosition,
    }));
    expect(remaining).toEqual(locked.filter(({ playerId }) => playerId !== leaving));

    expect(race.join(player('newcomer'), 4_600)).toBe('joined');
    expect(race.getState().participants).toEqual(
      expect.not.arrayContaining([expect.objectContaining({ playerId: 'newcomer' })]),
    );
    expect(race.getState().queuedPlayerIds).toEqual(['newcomer']);
  });

  it('keeps subscriptions, rotates routes and randomizes the next grid', () => {
    const players = new Map(
      Array.from({ length: 4 }, (_, index) => {
        const entry = player(`p${index}`);
        return [entry.playerId, entry] as const;
      }),
    );
    const race = new RaceManager({
      routes: RACE_ROUTES,
      timing: { countdownMs: 5_000, timeLimitMs: 100, resultsMs: 100 },
      gridLockLeadMs: 1_000,
      random: () => 0,
    });
    for (const entry of players.values()) race.join(entry, 0);
    race.advance(4_000, players);
    expect(race.getState().participants.map((entry) => entry.playerId)).not.toEqual([
      'p0',
      'p1',
      'p2',
      'p3',
    ]);
    race.advance(5_000, players);
    race.advance(5_100, players);
    expect(race.getState().status).toBe('results');
    race.advance(5_200, players);
    expect(race.getState()).toMatchObject({
      routeId: 'sprint-escalon-v1',
      nextRouteId: 'sprint-monumento-v1',
      status: 'countdown',
      roundNumber: 2,
      subscribedPlayerIds: expect.arrayContaining(['p0', 'p1', 'p2', 'p3']),
    });
  });

  it('keeps session bests separate for every route', () => {
    const routeA: RaceRouteDefinition = {
      id: 'sprint-centro-v1',
      name: 'A',
      lengthMeters: 40,
      gates,
      corridorToleranceMeters: 30,
    };
    const routeB: RaceRouteDefinition = {
      ...routeA,
      id: 'sprint-escalon-v1',
      name: 'B',
    };
    const race = manager({
      routes: [routeA, routeB],
      timing: { countdownMs: 5_000, timeLimitMs: 90_000, resultsMs: 100 },
    });
    const ana = player('ana');
    const players = new Map([['ana', ana]]);
    race.join(ana, 0);
    lockAndStart(race, players);
    race.onPlayerMovement(player('ana', gateOne), 6_000);
    race.onPlayerMovement(player('ana', gateTwo), 7_500);
    expect(race.getState().standings[0]!.timeMs).toBe(2_500);

    race.advance(7_600, players);
    expect(race.getState()).toMatchObject({
      routeId: 'sprint-escalon-v1',
      standings: [],
    });
    race.advance(11_600, players);
    race.advance(12_600, players);
    race.onPlayerMovement(player('ana', gateOne), 13_000);
    race.onPlayerMovement(player('ana', gateTwo), 14_500);
    expect(race.getState().standings[0]!.timeMs).toBe(1_900);

    race.advance(14_600, players);
    expect(race.getState()).toMatchObject({
      routeId: 'sprint-centro-v1',
      standings: [expect.objectContaining({ playerId: 'ana', timeMs: 2_500 })],
    });
  });

  it('marks unfinished drivers DNF and disqualifies sustained corridor exits', () => {
    const timeoutRace = manager();
    const ana = player('ana');
    timeoutRace.join(ana, 0);
    lockAndStart(timeoutRace, new Map([['ana', ana]]));
    timeoutRace.advance(95_000, new Map([['ana', ana]]));
    expect(timeoutRace.getState()).toMatchObject({
      status: 'results',
      resultsUntil: 103_000,
      participants: [expect.objectContaining({ status: 'dnf' })],
    });

    const corridorRace = manager({ corridorToleranceMeters: 30 });
    corridorRace.join(ana, 0);
    lockAndStart(corridorRace, new Map([['ana', ana]]));
    const outside = moveCoordinate(start, 0, 100);
    expect(corridorRace.onPlayerMovement(player('ana', outside), 6_000)).toBe(false);
    expect(corridorRace.onPlayerMovement(player('ana', outside), 9_001)).toBe(true);
    expect(corridorRace.getState().participants[0]!.status).toBe('dnf');
  });
});
