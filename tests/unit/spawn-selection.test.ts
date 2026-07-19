import { describe, expect, it } from 'vitest';
import { selectSpawnPoint } from '../../server/spawn.js';
import type { PlayerSnapshot, SpawnPoint } from '../../shared/contracts.js';

const spawns: SpawnPoint[] = [
  { id: 1, longitude: -89.19, latitude: 13.696, heading: 0 },
  { id: 2, longitude: -89.18, latitude: 13.696, heading: 90 },
  { id: 3, longitude: -89.17, latitude: 13.696, heading: 180 },
];

function playerAt(spawn: SpawnPoint, id: string): PlayerSnapshot {
  return {
    playerId: id,
    actorType: 'human',
    nickname: id,
    body: 'torogoz',
    color: 'cielo',
    longitude: spawn.longitude,
    latitude: spawn.latitude,
    heading: spawn.heading,
    speed: 0,
    serverTime: 0,
  };
}

describe('spawn selection', () => {
  it('chooses a point with the lowest current occupancy', () => {
    const players = [playerAt(spawns[0]!, 'p1'), playerAt(spawns[1]!, 'p2')];
    expect(selectSpawnPoint(players, () => 0.4, spawns).id).toBe(3);
  });

  it('resolves equal occupancy using the injected random source', () => {
    expect(selectSpawnPoint([], () => 0, spawns).id).toBe(1);
    expect(selectSpawnPoint([], () => 0.5, spawns).id).toBe(2);
    expect(selectSpawnPoint([], () => 0.9999, spawns).id).toBe(3);
  });

  it('does not count a player who has driven away from a spawn', () => {
    const movedPlayer = {
      ...playerAt(spawns[0]!, 'p1'),
      longitude: -89.195,
    };
    expect(selectSpawnPoint([movedPlayer], () => 0, spawns).id).toBe(1);
  });
});
