import { LOBBY_CAPACITY, RACE_CONFIG, WORLD_ID } from '../shared/world.js';

export interface ServerConfig {
  port: number;
  publicOrigin: string | null;
  worldId: string;
  maxPlayers: number;
  lobbyCapacity: number;
  snapshotHz: number;
  resumeTtlMs: number;
  guidesEnabled: boolean;
  freeRoamCollectiblesEnabled: boolean;
  logLevel: 'silent' | 'error' | 'warn' | 'info' | 'debug';
}

const LOG_LEVELS = new Set<ServerConfig['logLevel']>([
  'silent',
  'error',
  'warn',
  'info',
  'debug',
]);

function integerFromEnv(
  value: string | undefined,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < minimum || parsed > maximum) return fallback;
  return parsed;
}

function booleanFromEnv(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  const normalized = value.trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
  if (['0', 'false', 'no', 'off'].includes(normalized)) return false;
  return fallback;
}

export function loadServerConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const requestedLevel = env.LOG_LEVEL as ServerConfig['logLevel'] | undefined;
  const maxPlayers = integerFromEnv(env.MAX_PLAYERS, 32, 1, 1_000);
  const lobbyCapacity = Math.min(
    maxPlayers,
    integerFromEnv(env.LOBBY_CAPACITY, LOBBY_CAPACITY, 1, LOBBY_CAPACITY),
  );

  return {
    port: integerFromEnv(env.PORT, 3000, 1, 65_535),
    publicOrigin: env.PUBLIC_ORIGIN?.trim() || null,
    worldId: env.WORLD_ID?.trim() || WORLD_ID,
    maxPlayers,
    lobbyCapacity,
    snapshotHz: integerFromEnv(env.SNAPSHOT_HZ, 10, 1, 30),
    resumeTtlMs: integerFromEnv(env.RESUME_TTL_MS, 20_000, 1_000, 300_000),
    guidesEnabled: booleanFromEnv(env.GUIDES_ENABLED, false),
    freeRoamCollectiblesEnabled: booleanFromEnv(
      env.FREE_ROAM_COLLECTIBLES_ENABLED,
      false,
    ),
    logLevel: requestedLevel && LOG_LEVELS.has(requestedLevel) ? requestedLevel : 'info',
  };
}

export const DEFAULT_RACE_TIMING = {
  countdownMs: RACE_CONFIG.countdownMs,
  timeLimitMs: RACE_CONFIG.timeLimitMs,
  resultsMs: RACE_CONFIG.resultsMs,
};
