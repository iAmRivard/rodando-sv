import { distanceMeters } from '../shared/geo.js';
import type { PlayerSnapshot, SpawnPoint } from '../shared/contracts.js';
import { SPAWN_POINTS } from '../shared/world.js';

export const SPAWN_OCCUPANCY_RADIUS_METERS = 45;

export function selectSpawnPoint(
  players: ReadonlyArray<Pick<PlayerSnapshot, 'longitude' | 'latitude'>>,
  random: () => number = Math.random,
  spawnPoints: readonly SpawnPoint[] = SPAWN_POINTS,
): SpawnPoint {
  if (spawnPoints.length === 0) throw new Error('At least one spawn point is required');

  const occupancy = spawnPoints.map((spawn) => ({
    spawn,
    count: players.reduce(
      (count, player) =>
        count +
        (distanceMeters(
          [spawn.longitude, spawn.latitude],
          [player.longitude, player.latitude],
        ) <= SPAWN_OCCUPANCY_RADIUS_METERS
          ? 1
          : 0),
      0,
    ),
  }));
  const minimum = Math.min(...occupancy.map(({ count }) => count));
  const candidates = occupancy.filter(({ count }) => count === minimum);
  const randomValue = Math.min(Math.max(random(), 0), 0.999_999_999);
  const selected = candidates[Math.floor(randomValue * candidates.length)]!.spawn;
  return { ...selected };
}
