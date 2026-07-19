import { describe, expect, it } from 'vitest';
import { createRaceGrid, RaceManager } from '../../server/race.js';
import type { PlayerSnapshot, RaceGate } from '../../shared/contracts.js';
import { distanceMeters, moveCoordinate } from '../../shared/geo.js';

const start: [number, number] = [-89.1908911, 13.6962937];
const gateOne = moveCoordinate(start, 90, 20);
const gateTwo = moveCoordinate(start, 90, 40);
const gates: RaceGate[] = [start, gateOne, gateTwo].map((center, index) => ({
  index,
  center,
  radiusMeters: 8,
}));

function player(
  playerId: string,
  coordinate: [number, number] = start,
): PlayerSnapshot {
  return {
    playerId,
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

function manager(): RaceManager {
  return new RaceManager({
    gates,
    timing: { countdownMs: 5_000, timeLimitMs: 90_000, resultsMs: 8_000 },
    idFactory: () => 'race-1',
  });
}

describe('sprint race state', () => {
  it('builds eight distinct, ordered positions behind the start gate', () => {
    const grid = createRaceGrid(gates, 8);
    expect(grid).toHaveLength(8);
    expect(
      new Set(grid.map((placement) => `${placement.longitude},${placement.latitude}`)).size,
    ).toBe(8);
    expect(grid.map((placement) => placement.gridPosition)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8,
    ]);

    const rowDistances: number[] = [];
    for (let row = 0; row < 4; row += 1) {
      const pair = grid.slice(row * 2, row * 2 + 2);
      const average =
        pair.reduce(
          (sum, placement) =>
            sum + distanceMeters(start, [placement.longitude, placement.latitude]),
          0,
        ) / pair.length;
      rowDistances.push(average);
    }
    expect(rowDistances).toEqual([...rowDistances].sort((left, right) => left - right));

    for (const placement of grid) {
      const coordinate: [number, number] = [placement.longitude, placement.latitude];
      expect(distanceMeters(start, coordinate)).toBeLessThan(gates[0]!.radiusMeters);
      expect(distanceMeters(coordinate, gateOne)).toBeGreaterThan(
        distanceMeters(start, gateOne),
      );
      expect(placement.heading).toBeCloseTo(90, 3);
    }
  });

  it('starts a shared countdown, locks controls and supports a solo time trial', () => {
    const race = manager();
    const ana = player('ana');
    expect(race.join(ana, 1_000)).toBe('joined');
    expect(race.getState()).toMatchObject({
      status: 'countdown',
      raceId: 'race-1',
      startsAt: 6_000,
    });
    expect(race.isControlLocked('ana')).toBe(true);

    race.advance(6_000, new Map([['ana', ana]]));
    expect(race.getState().participants[0]).toMatchObject({
      status: 'racing',
      checkpoint: 1,
    });

    expect(race.onPlayerMovement(player('ana', gateOne), 7_000)).toBe(true);
    expect(race.getState().participants[0]!.checkpoint).toBe(2);
    expect(race.onPlayerMovement(player('ana', gateTwo), 8_500)).toBe(true);
    expect(race.getState()).toMatchObject({ status: 'results', resultsUntil: 16_500 });
    expect(race.getState().standings).toEqual([
      { playerId: 'ana', nickname: 'Piloto ana', timeMs: 2_500, position: 1 },
    ]);
  });

  it('only advances checkpoints in order', () => {
    const race = manager();
    const ana = player('ana');
    race.join(ana, 0);
    race.advance(5_000, new Map([['ana', ana]]));

    expect(race.onPlayerMovement(player('ana', gateTwo), 5_500)).toBe(false);
    expect(race.getState().participants[0]!.checkpoint).toBe(1);
    race.onPlayerMovement(player('ana', gateOne), 6_000);
    expect(race.getState().participants[0]!.checkpoint).toBe(2);
  });

  it('does not start a driver who joined ahead but was not placed inside the gate', () => {
    const race = manager();
    const ahead = player('ahead', moveCoordinate(start, 90, 100));
    expect(race.join(ahead, 0)).toBe('joined');
    race.advance(5_000, new Map([['ahead', ahead]]));
    expect(race.getState()).toMatchObject({
      status: 'results',
      participants: [{ playerId: 'ahead', status: 'dnf' }],
    });
  });

  it('accepts up to eight drivers and queues late arrivals for the next race', () => {
    const race = manager();
    const active = Array.from({ length: 8 }, (_, index) => player(`p${index}`));
    for (const entry of active) expect(race.join(entry, 0)).toBe('joined');
    expect(race.join(player('overflow'), 0)).toBe('full');
    race.advance(5_000, new Map(active.map((entry) => [entry.playerId, entry])));

    expect(race.join(player('late'), 5_100)).toBe('joined');
    expect(race.getState().participants.at(-1)).toMatchObject({
      playerId: 'late',
      status: 'queued',
    });
  });

  it('marks unfinished drivers DNF at 90 seconds and keeps results for eight seconds', () => {
    const race = manager();
    const ana = player('ana');
    race.join(ana, 0);
    race.advance(5_000, new Map([['ana', ana]]));
    race.advance(95_000, new Map([['ana', ana]]));
    expect(race.getState()).toMatchObject({
      status: 'results',
      resultsUntil: 103_000,
      participants: [{ status: 'dnf' }],
    });
    race.advance(103_000, new Map());
    expect(race.getState()).toMatchObject({ status: 'open', raceId: null });
  });

  it('disqualifies a driver who remains outside the race corridor', () => {
    const race = new RaceManager({
      gates,
      corridorToleranceMeters: 30,
      timing: { countdownMs: 5_000, timeLimitMs: 90_000, resultsMs: 8_000 },
    });
    const ana = player('ana');
    race.join(ana, 0);
    race.advance(5_000, new Map([['ana', ana]]));
    const outside = moveCoordinate(start, 0, 100);
    expect(race.onPlayerMovement(player('ana', outside), 6_000)).toBe(false);
    expect(race.onPlayerMovement(player('ana', outside), 9_001)).toBe(true);
    expect(race.getState().participants[0]!.status).toBe('dnf');
  });
});
