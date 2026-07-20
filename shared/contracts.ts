export const CAR_BODIES = ['torogoz', 'volcan-gt', 'coyote-4x4'] as const;
export const CAR_COLORS = ['cielo', 'copinol', 'magma', 'obsidiana', 'bosque', 'arena'] as const;
export const RACE_ROUTE_IDS = [
  'sprint-centro-v1',
  'sprint-escalon-v1',
  'sprint-monumento-v1',
] as const;
export const QUICK_MESSAGE_IDS = ['hello', 'race', 'follow', 'good-game'] as const;
export const CLIENT_METRIC_NAMES = [
  'map-ready',
  'first-drive',
  'invite-shared',
  'session-depth',
] as const;
export const CLIENT_METRIC_BUCKETS = ['<1s', '1-3s', '3-5s', '>5s'] as const;
export const SESSION_DEPTH_MILESTONES = ['2m', '5m', '10m'] as const;

export type CarBody = (typeof CAR_BODIES)[number];
export type CarColor = (typeof CAR_COLORS)[number];
export type RaceRouteId = (typeof RACE_ROUTE_IDS)[number];
export type QuickMessageId = (typeof QUICK_MESSAGE_IDS)[number];
export type ClientMetricName = (typeof CLIENT_METRIC_NAMES)[number];
export type ClientMetricBucket = (typeof CLIENT_METRIC_BUCKETS)[number];
export type SessionDepthMilestone = (typeof SESSION_DEPTH_MILESTONES)[number];
export type PlayerActorType = 'human' | 'guide';
export type FreeRoamPickupKind = 'common' | 'rare';
export type FreeRoamAuraTier = 0 | 5 | 10 | 25;

export interface JoinProfile {
  nickname: string;
  body: CarBody;
  color: CarColor;
  resumeToken?: string;
}

export interface WorldJoinRequest extends JoinProfile {
  roomCode?: string;
}

export type SocialAction =
  | { kind: 'horn' }
  | { kind: 'quick-message'; messageId: QuickMessageId };

export interface SocialSignal {
  signalId: string;
  playerId: string;
  action: SocialAction;
  serverTime: number;
  expiresAt: number;
}

export type ClientMetric =
  | {
      name: 'map-ready' | 'first-drive';
      bucket: ClientMetricBucket;
      device: 'mobile' | 'desktop';
    }
  | {
      name: 'invite-shared';
      bucket?: never;
      device: 'mobile' | 'desktop';
    }
  | {
      name: 'session-depth';
      milestone: SessionDepthMilestone;
      bucket?: never;
      device: 'mobile' | 'desktop';
    };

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
  actorType: PlayerActorType;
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
  modeId: 'ruta-relampago-v1';
  routeId: RaceRouteId;
  routeName: string;
  routeLengthMeters: number;
  nextRouteId: RaceRouteId;
  roundNumber: number;
  raceId: string | null;
  status: RaceStatus;
  heatCapacity: number;
  participants: RaceParticipant[];
  queuedPlayerIds: string[];
  gates: RaceGate[];
  startsAt: number | null;
  gridLocksAt: number | null;
  deadlineAt: number | null;
  resultsUntil: number | null;
  subscribedPlayerIds: string[];
  standings: RaceStanding[];
}

export interface FreeRoamPickup {
  pickupId: string;
  kind: FreeRoamPickupKind;
  value: 1 | 3;
  longitude: number;
  latitude: number;
  expiresAt: number;
}

export interface FreeRoamStanding {
  playerId: string;
  nickname: string;
  currentStreak: number;
  bestStreak: number;
  auraTier: FreeRoamAuraTier;
  position: number;
}

export interface FreeRoamSelf extends FreeRoamStanding {
  expiresAt: number | null;
}

export interface FreeRoamState {
  enabled: boolean;
  revision: number;
  serverTime: number;
  streakWindowMs: number;
  pickups: FreeRoamPickup[];
  standings: FreeRoamStanding[];
  self: FreeRoamSelf | null;
}

export interface FreeRoamDelta {
  revision: number;
  serverTime: number;
  upsertedPickups: FreeRoamPickup[];
  removedPickupIds: string[];
  standings: FreeRoamStanding[];
}

export interface FreeRoamAward {
  pickupId: string;
  kind: FreeRoamPickupKind;
  value: 1 | 3;
  currentStreak: number;
  bestStreak: number;
  auraTier: FreeRoamAuraTier;
  milestone: 5 | 10 | 25 | null;
  serverTime: number;
  expiresAt: number;
}

export interface WorldJoined {
  selfId: string;
  resumeToken: string;
  resumed: boolean;
  worldId: string;
  roomCode: string;
  roomCapacity: number;
  serverTime: number;
  spawn: SpawnPoint;
  players: PlayerSnapshot[];
  race: RaceState;
  freeRoam: FreeRoamState;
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
  | 'ROOM_NOT_FOUND'
  | 'ROOM_FULL'
  | 'INVALID_STATE';

export interface SystemError {
  code: SystemErrorCode;
  message: string;
  recoverable: boolean;
}

export interface ClientToServerEvents {
  'world:join': (profile: WorldJoinRequest) => void;
  'player:state': (state: PlayerStateInput) => void;
  'race:join': () => void;
  'race:leave': () => void;
  'social:action': (action: SocialAction) => void;
  'client:metric': (metric: ClientMetric) => void;
}

export interface ServerToClientEvents {
  'world:joined': (payload: WorldJoined) => void;
  'world:snapshot': (payload: WorldSnapshot) => void;
  'player:left': (playerId: string) => void;
  'player:correction': (payload: PlayerCorrection) => void;
  'race:state': (payload: RaceState) => void;
  'social:signal': (payload: SocialSignal) => void;
  'free-roam:delta': (payload: FreeRoamDelta) => void;
  'free-roam:award': (payload: FreeRoamAward) => void;
  'system:error': (payload: SystemError) => void;
}
