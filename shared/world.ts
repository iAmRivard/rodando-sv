import type { RaceGate, SpawnPoint } from './contracts.js';

export const WORLD_ID = 'san-salvador';
export const MAX_PLAYER_SPEED_MPS = 26;
export const NETWORK_INPUT_HZ = 10;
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

const gateCenters: Array<[number, number]> = [
  [-89.1908911, 13.6962937],
  [-89.1891019, 13.6962088],
  [-89.1887465, 13.6978259],
  [-89.1868858, 13.6976551],
  [-89.1853346, 13.6984155],
  [-89.1840582, 13.6996722],
];

export const RACE_GATES: RaceGate[] = gateCenters.map((center, index) => ({
  index,
  center,
  radiusMeters: index === 0 ? 30 : 24,
}));

export const RACE_CONFIG = {
  modeId: 'sprint-centro-v1' as const,
  lengthMeters: 1_010,
  maxParticipants: 8,
  countdownMs: 5_000,
  timeLimitMs: 90_000,
  resultsMs: 8_000,
  corridorToleranceMeters: 110,
  joinRadiusMeters: 150,
};

export const CAR_COLOR_HEX = {
  cielo: '#11bfd2',
  copinol: '#c58a32',
  magma: '#d84c42',
  obsidiana: '#4b4854',
  bosque: '#39785f',
  arena: '#ad8255',
} as const;
