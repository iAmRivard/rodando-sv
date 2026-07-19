import type { RaceGate, RaceRouteId, SpawnPoint } from './contracts.js';

export const WORLD_ID = 'san-salvador';
export const MAX_PLAYER_SPEED_MPS = 38;
export const NETWORK_INPUT_HZ = 10;
export const LOBBY_CAPACITY = 32;
export const RACE_HEAT_CAPACITY = 12;
export const MAP_BOUNDS: [[number, number], [number, number]] = [
  [-90.2, 13.05],
  [-87.6, 14.55],
];

export const SPAWN_POINTS: SpawnPoint[] = [
  { id: 2210, longitude: -89.1912522, latitude: 13.6964445, heading: 96 },
  { id: 2236, longitude: -89.1914517, latitude: 13.6963452, heading: 96 },
  { id: 2086, longitude: -89.1902139, latitude: 13.6967172, heading: 8 },
  { id: 2164, longitude: -89.1909733, latitude: 13.6954676, heading: 8 },
  { id: 2053, longitude: -89.1899455, latitude: 13.6962072, heading: 95 },
  { id: 2278, longitude: -89.1917747, latitude: 13.6955437, heading: 6 },
  { id: 2065, longitude: -89.1900485, latitude: 13.6953332, heading: 6 },
  { id: 2036, longitude: -89.1898368, latitude: 13.6970777, heading: 6 },
];

const centroGateCenters: Array<[number, number]> = [
  [-89.1908911, 13.6962937],
  [-89.1891019, 13.6962088],
  [-89.1887465, 13.6978259],
  [-89.1868858, 13.6976551],
  [-89.1853346, 13.6984155],
  [-89.1840582, 13.6996722],
];

const escalonGateCenters: Array<[number, number]> = [
  [-89.2398764, 13.7027431],
  [-89.2417162, 13.7029363],
  [-89.2435597, 13.7030931],
  [-89.2454028, 13.7032544],
  [-89.2472456, 13.7034197],
  [-89.2489734, 13.7039127],
];

const monumentoGateCenters: Array<[number, number]> = [
  [-89.2170152, 13.7007089],
  [-89.219031, 13.7008355],
  [-89.2210425, 13.7010416],
  [-89.2230563, 13.7012243],
  [-89.2249123, 13.7016928],
  [-89.2241597, 13.7008727],
];

function createGates(centers: Array<[number, number]>): RaceGate[] {
  return centers.map((center, index) => ({
    index,
    center,
    radiusMeters: index === 0 ? 30 : 24,
  }));
}

export interface RaceRouteDefinition {
  id: RaceRouteId;
  name: string;
  lengthMeters: number;
  gates: RaceGate[];
  corridorToleranceMeters: number;
}

export const RACE_ROUTES: readonly RaceRouteDefinition[] = [
  {
    id: 'sprint-centro-v1',
    name: 'Sprint Centro',
    lengthMeters: 1_010,
    gates: createGates(centroGateCenters),
    corridorToleranceMeters: 110,
  },
  {
    id: 'sprint-escalon-v1',
    name: 'Sprint Escalón',
    lengthMeters: 999.61,
    gates: createGates(escalonGateCenters),
    corridorToleranceMeters: 110,
  },
  {
    id: 'sprint-monumento-v1',
    name: 'Sprint Monumento',
    lengthMeters: 1_092.63,
    gates: createGates(monumentoGateCenters),
    corridorToleranceMeters: 110,
  },
];

export const RACE_GATES: RaceGate[] = RACE_ROUTES[0]!.gates.map((gate) => ({
  ...gate,
  center: [...gate.center] as [number, number],
}));

export const RACE_CONFIG = {
  modeId: 'ruta-relampago-v1' as const,
  lengthMeters: RACE_ROUTES[0]!.lengthMeters,
  maxParticipants: RACE_HEAT_CAPACITY,
  countdownMs: 5_000,
  gridLockLeadMs: 1_000,
  timeLimitMs: 90_000,
  resultsMs: 8_000,
  corridorToleranceMeters: 110,
  joinRadiusMeters: 150,
};

export const SOCIAL_CONFIG = {
  proximityMeters: 250,
  hornCooldownMs: 1_200,
  quickMessageCooldownMs: 2_500,
  hornTtlMs: 1_200,
  quickMessageTtlMs: 2_400,
} as const;

export const CAR_COLOR_HEX = {
  cielo: '#11bfd2',
  copinol: '#c58a32',
  magma: '#d84c42',
  obsidiana: '#4b4854',
  bosque: '#39785f',
  arena: '#ad8255',
} as const;
