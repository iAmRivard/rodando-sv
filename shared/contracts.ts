export const CAR_BODIES = ['torogoz', 'volcan-gt', 'coyote-4x4'] as const;
export const CAR_COLORS = ['cielo', 'copinol', 'magma', 'obsidiana', 'bosque', 'arena'] as const;

export type CarBody = (typeof CAR_BODIES)[number];
export type CarColor = (typeof CAR_COLORS)[number];

export interface JoinProfile {
  nickname: string;
  body: CarBody;
  color: CarColor;
  resumeToken?: string;
}

export interface PlayerStateInput {
  seq: number;
  longitude: number;
  latitude: number;
  heading: number;
  speed: number;
  clientTime: number;
}

export interface PlayerSnapshot {
  playerId: string;
  nickname: string;
  body: CarBody;
  color: CarColor;
  longitude: number;
  latitude: number;
  heading: number;
  speed: number;
  serverTime: number;
}

export interface SpawnPoint {
  id: number;
  longitude: number;
  latitude: number;
  heading: number;
}

export type RaceStatus = 'open' | 'countdown' | 'running' | 'results';
export type RaceParticipantStatus = 'queued' | 'ready' | 'racing' | 'finished' | 'dnf';

export interface RaceGate {
  index: number;
  center: [number, number];
  radiusMeters: number;
}

export interface RaceParticipant {
  playerId: string;
  nickname: string;
  gridPosition: number;
  checkpoint: number;
  status: RaceParticipantStatus;
  finishTimeMs?: number;
}

export interface RaceStanding {
  playerId: string;
  nickname: string;
  timeMs: number | null;
  position: number;
}

export interface RaceState {
  modeId: 'sprint-centro-v1';
  raceId: string | null;
  status: RaceStatus;
  participants: RaceParticipant[];
  gates: RaceGate[];
  startsAt: number | null;
  deadlineAt: number | null;
  resultsUntil: number | null;
  standings: RaceStanding[];
}

export interface WorldJoined {
  selfId: string;
  resumeToken: string;
  resumed: boolean;
  worldId: string;
  serverTime: number;
  spawn: SpawnPoint;
  players: PlayerSnapshot[];
  race: RaceState;
}

export interface WorldSnapshot {
  serverTime: number;
  players: PlayerSnapshot[];
}

export interface PlayerCorrection {
  reason: 'bounds' | 'speed' | 'displacement' | 'invalid';
  state: PlayerSnapshot;
}

export type SystemErrorCode =
  | 'INVALID_PROFILE'
  | 'SERVER_FULL'
  | 'NOT_JOINED'
  | 'RATE_LIMITED'
  | 'RACE_FULL'
  | 'RACE_LOCKED'
  | 'INVALID_STATE';

export interface SystemError {
  code: SystemErrorCode;
  message: string;
  recoverable: boolean;
}

export interface ClientToServerEvents {
  'world:join': (profile: JoinProfile) => void;
  'player:state': (state: PlayerStateInput) => void;
  'race:join': () => void;
  'race:leave': () => void;
}

export interface ServerToClientEvents {
  'world:joined': (payload: WorldJoined) => void;
  'world:snapshot': (payload: WorldSnapshot) => void;
  'player:left': (playerId: string) => void;
  'player:correction': (payload: PlayerCorrection) => void;
  'race:state': (payload: RaceState) => void;
  'system:error': (payload: SystemError) => void;
}
