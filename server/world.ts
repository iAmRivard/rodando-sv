import { randomBytes, randomUUID } from 'node:crypto';
import type { Server, Socket } from 'socket.io';
import type {
  ClientToServerEvents,
  FreeRoamAward,
  FreeRoamDelta,
  FreeRoamPickup,
  FreeRoamStanding,
  JoinProfile,
  PlayerCorrection,
  PlayerSnapshot,
  PlayerStateInput,
  RaceState,
  ServerToClientEvents,
  SocialAction,
  SocialSignal,
  SpawnPoint,
  SystemError,
  WorldJoined,
} from '../shared/contracts.js';
import { distanceMeters } from '../shared/geo.js';
import {
  MAX_PLAYER_SPEED_MPS,
  RACE_HEAT_CAPACITY,
  SOCIAL_CONFIG,
} from '../shared/world.js';
import type { ServerConfig } from './config.js';
import type { Logger } from './logger.js';
import {
  FREE_ROAM_DELTA_INTERVAL_MS,
  type FreeRoamHuman,
  type FreeRoamManagerOptions,
} from './free-roam.js';
import {
  GUIDE_ADJUSTMENT_INTERVAL_MS,
  GUIDE_GLOBAL_LIMIT,
  GUIDE_MOVEMENT_INTERVAL_MS,
  GuideManager,
  guideTargetForHumanCount,
  loadGuideRouteCatalog,
  type GuideRoute,
} from './guides.js';
import {
  AnonymousMetrics,
  clientMetricDeduplicationKey,
  entryOccupancyBucket,
  type EntryOccupancyBucket,
  type OperationalAggregate,
  type SessionDevice,
} from './metrics.js';
import { validateMovement } from './movement.js';
import { SlidingWindowRateLimiter } from './rate-limit.js';
import { type RaceManagerOptions } from './race.js';
import { RoomDirectory, type RoomRuntime } from './rooms.js';
import {
  parseClientMetric,
  parseJoinProfile,
  parseSocialAction,
  sanitizeRoomCode,
} from './sanitize.js';
import { selectSpawnPoint } from './spawn.js';

type GameServer = Server<ClientToServerEvents, ServerToClientEvents>;
type GameSocket = Socket<ClientToServerEvents, ServerToClientEvents>;
const DEFAULT_JOIN_TIMEOUT_MS = 10_000;
const INITIAL_MOVEMENT_CREDIT_METERS = 5;

interface ActivePlayer {
  playerId: string;
  socketId: string;
  roomCode: string;
  profile: Omit<JoinProfile, 'resumeToken'>;
  resumeToken: string;
  spawn: SpawnPoint;
  snapshot: PlayerSnapshot;
  lastSequence: number;
  lastAcceptedAt: number;
  movementCreditMeters: number;
  limiter: SlidingWindowRateLimiter;
  lastRateErrorAt: number;
  lastHornAt: number;
  lastQuickMessageAt: number;
  seenMetricKeys: Set<string>;
  entryOccupancy: EntryOccupancyBucket;
  device: SessionDevice | null;
  maximumObservedSpeedMps: number;
  hasFreeRoamCollected: boolean;
}

interface DetachedSession {
  playerId: string;
  roomCode: string;
  profile: Omit<JoinProfile, 'resumeToken'>;
  resumeToken: string;
  spawn: SpawnPoint;
  snapshot: PlayerSnapshot;
  lastSequence: number;
  lastAcceptedAt: number;
  movementCreditMeters: number;
  lastHornAt: number;
  lastQuickMessageAt: number;
  seenMetricKeys: Set<string>;
  entryOccupancy: EntryOccupancyBucket;
  device: SessionDevice | null;
  maximumObservedSpeedMps: number;
  hasFreeRoamCollected: boolean;
  expiresAt: number;
}

interface PendingFreeRoamDelta {
  revision: number;
  serverTime: number;
  standings: FreeRoamStanding[];
  pickupOperations: Map<string, FreeRoamPickup | null>;
}

export interface GameWorldOptions {
  now?: () => number;
  random?: () => number;
  playerIdFactory?: () => string;
  tokenFactory?: () => string;
  signalIdFactory?: () => string;
  roomCodeFactory?: () => string;
  race?: RaceManagerOptions;
  joinTimeoutMs?: number;
  metricsIntervalMs?: number;
  guideRoutes?: readonly GuideRoute[];
  guideAdjustmentIntervalMs?: number;
  guideMovementIntervalMs?: number;
  guideLimit?: number;
  freeRoam?: Omit<FreeRoamManagerOptions, 'enabled'>;
}

export interface WorldHealth {
  ok: true;
  worldId: string;
  players: number;
  capacity: number;
  connections: number;
  rooms: number;
  roomCapacity: number;
  reservedSessions: number;
  guides: {
    enabled: boolean;
    active: number;
    limit: number;
  };
  freeRoam: {
    enabled: boolean;
    rooms: number;
    pickups: number;
  };
  occupancy: {
    minimum: number;
    maximum: number;
    average: number;
  };
  metrics: {
    activity: ReturnType<AnonymousMetrics['getActivity']>;
    client: ReturnType<AnonymousMetrics['getClientAggregates']>;
    sessionMaximumSpeed: ReturnType<AnonymousMetrics['getSessionSpeedAggregates']>;
    freeRoamBestStreak: ReturnType<
      AnonymousMetrics['getFreeRoamBestStreakAggregates']
    >;
  };
  rssBytes: number;
  tickLagMs: number;
  uptimeSeconds: number;
}

function publicProfile(profile: JoinProfile): Omit<JoinProfile, 'resumeToken'> {
  return { nickname: profile.nickname, body: profile.body, color: profile.color };
}

function cloneSnapshot(snapshot: PlayerSnapshot): PlayerSnapshot {
  return { ...snapshot };
}

function rawRoomCode(value: unknown): { supplied: boolean; code: string | null } {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { supplied: false, code: null };
  }
  const candidate = (value as Record<string, unknown>).roomCode;
  if (candidate === undefined || candidate === null || candidate === '') {
    return { supplied: false, code: null };
  }
  return { supplied: true, code: sanitizeRoomCode(candidate) };
}

export class GameWorld {
  readonly rooms: RoomDirectory;

  private readonly activePlayers = new Map<string, ActivePlayer>();
  private readonly socketPlayers = new Map<string, string>();
  private readonly sessions = new Map<string, DetachedSession>();
  private readonly connectedSockets = new Set<string>();
  private readonly joinTimers = new Map<string, NodeJS.Timeout>();
  private readonly startedAt: number;
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly playerIdFactory: () => string;
  private readonly tokenFactory: () => string;
  private readonly signalIdFactory: () => string;
  private readonly joinTimeoutMs: number;
  private readonly metricsIntervalMs: number;
  private readonly metrics: AnonymousMetrics;
  private readonly guideManagers = new Map<string, GuideManager>();
  private readonly pendingFreeRoamDeltas = new Map<string, PendingFreeRoamDelta>();
  private readonly lastFreeRoamDeltaAt = new Map<string, number>();
  private readonly guideRoutes: readonly GuideRoute[];
  private readonly guideAdjustmentIntervalMs: number;
  private readonly guideMovementIntervalMs: number;
  private readonly guideLimit: number;
  private lastTickAt: number;
  private lastTickLagMs = 0;

  constructor(
    private readonly io: GameServer,
    private readonly config: ServerConfig,
    private readonly logger: Logger,
    options: GameWorldOptions = {},
  ) {
    this.now = options.now ?? Date.now;
    this.random = options.random ?? Math.random;
    this.playerIdFactory = options.playerIdFactory ?? randomUUID;
    this.tokenFactory = options.tokenFactory ?? (() => randomBytes(24).toString('base64url'));
    this.signalIdFactory = options.signalIdFactory ?? randomUUID;
    this.joinTimeoutMs = Math.max(100, options.joinTimeoutMs ?? DEFAULT_JOIN_TIMEOUT_MS);
    this.metricsIntervalMs = Math.max(1_000, options.metricsIntervalMs ?? 60_000);
    this.startedAt = this.now();
    this.lastTickAt = this.startedAt;
    this.metrics = new AnonymousMetrics(this.startedAt);
    this.guideRoutes = config.guidesEnabled
      ? options.guideRoutes ?? loadGuideRouteCatalog()
      : [];
    this.guideAdjustmentIntervalMs = Math.max(
      0,
      options.guideAdjustmentIntervalMs ?? GUIDE_ADJUSTMENT_INTERVAL_MS,
    );
    this.guideMovementIntervalMs = Math.max(
      1,
      options.guideMovementIntervalMs ?? GUIDE_MOVEMENT_INTERVAL_MS,
    );
    this.guideLimit = Math.max(
      0,
      Math.min(GUIDE_GLOBAL_LIMIT, Math.floor(options.guideLimit ?? GUIDE_GLOBAL_LIMIT)),
    );
    this.rooms = new RoomDirectory(config.worldId, {
      capacity: config.lobbyCapacity,
      codeFactory: options.roomCodeFactory,
      race: {
        ...options.race,
        maxSubscribers: Math.min(
          config.lobbyCapacity,
          options.race?.maxSubscribers ?? config.lobbyCapacity,
        ),
        heatCapacity: Math.min(
          config.lobbyCapacity,
          options.race?.heatCapacity ??
            options.race?.maxParticipants ??
            RACE_HEAT_CAPACITY,
        ),
        random: options.race?.random ?? this.random,
      },
      freeRoam: {
        ...options.freeRoam,
        enabled: config.freeRoamCollectiblesEnabled,
        now: this.now,
        random: options.freeRoam?.random ?? this.random,
      },
      now: this.now,
    });
  }

  attach(socket: GameSocket): void {
    const connectionCeiling = this.config.maxPlayers + this.config.lobbyCapacity;
    if (this.connectedSockets.size >= connectionCeiling) {
      const rejectionTimer = setTimeout(() => {
        if (!socket.connected) return;
        this.emitError(socket, 'SERVER_FULL', 'El servidor está lleno. Intenta de nuevo pronto.', true);
        socket.disconnect(true);
      }, 25);
      rejectionTimer.unref();
      return;
    }
    this.connectedSockets.add(socket.id);
    const joinTimer = setTimeout(() => {
      if (this.socketPlayers.has(socket.id) || !socket.connected) return;
      this.emitError(socket, 'NOT_JOINED', 'La sesión de ingreso expiró. Vuelve a conectarte.', true);
      socket.disconnect(true);
    }, this.joinTimeoutMs);
    joinTimer.unref();
    this.joinTimers.set(socket.id, joinTimer);
    socket.on('world:join', (profile) => this.handleJoin(socket, profile as unknown));
    socket.on('player:state', (state) => this.handlePlayerState(socket, state as unknown));
    socket.on('race:join', () => this.handleRaceJoin(socket));
    socket.on('race:leave', () => this.handleRaceLeave(socket));
    socket.on('social:action', (action) => this.handleSocialAction(socket, action as unknown));
    socket.on('client:metric', (metric) => this.handleClientMetric(socket, metric as unknown));
    socket.on('disconnect', () => this.handleDisconnect(socket));
  }

  tick(): void {
    const now = this.now();
    const expectedInterval = 1_000 / this.config.snapshotHz;
    this.lastTickLagMs = Math.max(0, now - this.lastTickAt - expectedInterval);
    this.lastTickAt = now;
    this.metrics.observeTickLag(this.lastTickLagMs);
    this.cleanupExpiredSessions(now);
    this.cleanupOrphanedGuideManagers();

    const rooms = [...this.rooms.rooms].sort(
      (left, right) => left.createdAt - right.createdAt,
    );
    const humansByRoom = new Map(
      rooms.map((room) => [room.code, this.getHumanSnapshots(room, now)]),
    );
    const guideTargets = new Map<string, number>();
    let unallocatedGuides = this.guideLimit;
    for (const room of rooms) {
      const desired = guideTargetForHumanCount(humansByRoom.get(room.code)?.length ?? 0);
      const allocated = Math.min(desired, unallocatedGuides);
      guideTargets.set(room.code, allocated);
      unallocatedGuides -= allocated;
    }

    let activeGuideCount = this.activeGuideCount();

    for (const room of rooms) {
      const humans = humansByRoom.get(room.code) ?? [];
      const guideManager = this.reconcileGuides(
        room,
        humans,
        Math.max(0, this.guideLimit - activeGuideCount),
        guideTargets.get(room.code) ?? 0,
        now,
      );
      activeGuideCount = this.activeGuideCount();
      const before = room.race.getState();
      if (
        room.race.advance(
          now,
          this.publicPlayerMap(room),
          room.reservedPlayerIds,
        )
      ) {
        const after = room.race.getState();
        this.observeRaceTransition(before, after);
        if (after.status === 'countdown') this.applyRaceGrid(room, now);
        this.broadcastRaceState(room);
      }
      const freeRoamTick = room.freeRoam.tick(this.freeRoamHumans(room), now);
      if (freeRoamTick) {
        this.metrics.recordActivity(
          'freeRoamSpawned',
          freeRoamTick.spawnedPickupCount,
        );
        this.metrics.recordActivity(
          'freeRoamExpired',
          freeRoamTick.expiredPickupCount,
        );
        this.queueFreeRoamDelta(room, freeRoamTick.delta);
      }
      this.flushFreeRoamDelta(room, now);
      this.io.to(room.socketRoom).emit('world:snapshot', {
        serverTime: now,
        players: this.getNetworkSnapshots(room, now),
      });
      if (guideManager) {
        this.sendGuideGreetings(
          room,
          guideManager,
          humans,
          guideTargets.get(room.code) ?? 0,
          now,
        );
      }
    }

    this.metrics.flushIfDue(
      now,
      this.logger,
      this.operationalAggregate(),
      this.metricsIntervalMs,
    );
  }

  getHealth(): WorldHealth {
    const operational = this.operationalAggregate();
    return {
      ok: true,
      worldId: this.config.worldId,
      players: this.activePlayers.size,
      capacity: this.config.maxPlayers,
      connections: this.connectedSockets.size,
      rooms: this.rooms.size,
      roomCapacity: this.rooms.capacity,
      reservedSessions: this.sessions.size,
      guides: {
        enabled: this.config.guidesEnabled,
        active: this.activeGuideCount(),
        limit: this.guideLimit,
      },
      freeRoam: {
        enabled: this.config.freeRoamCollectiblesEnabled,
        rooms: this.config.freeRoamCollectiblesEnabled ? this.rooms.size : 0,
        pickups: this.rooms.rooms.reduce(
          (sum, room) => sum + room.freeRoam.pickupCount,
          0,
        ),
      },
      occupancy: {
        minimum: operational.occupancyMinimum,
        maximum: operational.occupancyMaximum,
        average: operational.occupancyAverage,
      },
      metrics: {
        activity: this.metrics.getActivity(),
        client: this.metrics.getClientAggregates(),
        sessionMaximumSpeed: this.metrics.getSessionSpeedAggregates(),
        freeRoamBestStreak: this.metrics.getFreeRoamBestStreakAggregates(),
      },
      rssBytes: process.memoryUsage().rss,
      tickLagMs: Math.round(this.lastTickLagMs),
      uptimeSeconds: Math.max(0, Math.floor((this.now() - this.startedAt) / 1_000)),
    };
  }

  private handleJoin(socket: GameSocket, rawRequest: unknown): void {
    if (this.socketPlayers.has(socket.id)) {
      this.emitError(socket, 'INVALID_STATE', 'Ya ingresaste a este mundo.', true);
      return;
    }
    const profile = parseJoinProfile(rawRequest);
    if (!profile) {
      this.emitError(socket, 'INVALID_PROFILE', 'Revisa el apodo, la carrocería y el color.', true);
      return;
    }
    const requestedRoom = rawRoomCode(rawRequest);
    if (requestedRoom.supplied && !requestedRoom.code) {
      this.metrics.recordActivity('inviteJoinFailure');
      this.emitError(socket, 'ROOM_NOT_FOUND', 'El enlace de sala no es válido.', true);
      return;
    }

    const now = this.now();
    this.cleanupExpiredSessions(now);
    let resumable = profile.resumeToken ? this.sessions.get(profile.resumeToken) : undefined;
    let supersededSession: DetachedSession | undefined;
    if (
      resumable &&
      requestedRoom.code &&
      requestedRoom.code !== resumable.roomCode
    ) {
      supersededSession = resumable;
      resumable = undefined;
    }
    if (resumable && (!requestedRoom.code || requestedRoom.code === resumable.roomCode)) {
      const room = this.rooms.get(resumable.roomCode);
      if (room) {
        this.sessions.delete(resumable.resumeToken);
        const active: ActivePlayer = {
          ...resumable,
          profile: publicProfile(profile),
          socketId: socket.id,
          resumeToken: this.tokenFactory(),
          snapshot: {
            ...resumable.snapshot,
            nickname: profile.nickname,
            body: profile.body,
            color: profile.color,
            serverTime: now,
          },
          lastSequence: -1,
          lastAcceptedAt: now,
          movementCreditMeters: INITIAL_MOVEMENT_CREDIT_METERS,
          limiter: new SlidingWindowRateLimiter(15),
          lastRateErrorAt: 0,
          lastHornAt: resumable.lastHornAt,
          lastQuickMessageAt: resumable.lastQuickMessageAt,
          seenMetricKeys: new Set(resumable.seenMetricKeys),
        };
        this.activate(socket, active, room, true);
        return;
      }
      this.expireSession(resumable, now);
    }

    const reservationCredit = supersededSession ? 1 : 0;
    if (
      this.activePlayers.size + this.sessions.size - reservationCredit >=
      this.config.maxPlayers
    ) {
      this.emitError(socket, 'SERVER_FULL', 'El servidor está lleno. Intenta de nuevo pronto.', true);
      return;
    }

    const roomCountBefore = this.rooms.size;
    const resolution = this.rooms.resolve(requestedRoom.code ?? undefined);
    if (resolution.kind === 'not-found') {
      this.metrics.recordActivity('inviteJoinFailure');
      this.emitError(socket, 'ROOM_NOT_FOUND', 'La sala ya no está disponible.', true);
      return;
    }
    if (resolution.kind === 'full') {
      this.metrics.recordActivity('inviteJoinFailure');
      this.emitError(socket, 'ROOM_FULL', 'La sala está llena. Puedes entrar a otra.', true);
      return;
    }
    if (this.rooms.size > roomCountBefore) this.metrics.recordActivity('roomCreated');
    if (requestedRoom.code) this.metrics.recordActivity('inviteJoinSuccess');
    if (supersededSession) this.expireSession(supersededSession, now);

    const room = resolution.room;
    const spawn = selectSpawnPoint(this.getOccupiedSnapshots(room, now), this.random);
    const playerId = this.playerIdFactory();
    const snapshot: PlayerSnapshot = {
      playerId,
      actorType: 'human',
      nickname: profile.nickname,
      body: profile.body,
      color: profile.color,
      longitude: spawn.longitude,
      latitude: spawn.latitude,
      heading: spawn.heading,
      speed: 0,
      serverTime: now,
    };
    const active: ActivePlayer = {
      playerId,
      socketId: socket.id,
      roomCode: room.code,
      profile: publicProfile(profile),
      resumeToken: this.tokenFactory(),
      spawn,
      snapshot,
      lastSequence: -1,
      lastAcceptedAt: now,
      movementCreditMeters: INITIAL_MOVEMENT_CREDIT_METERS,
      limiter: new SlidingWindowRateLimiter(15),
      lastRateErrorAt: 0,
      lastHornAt: Number.NEGATIVE_INFINITY,
      lastQuickMessageAt: Number.NEGATIVE_INFINITY,
      seenMetricKeys: new Set(),
      entryOccupancy: entryOccupancyBucket(room.activePlayerIds.size + 1),
      device: null,
      maximumObservedSpeedMps: 0,
      hasFreeRoamCollected: false,
    };
    this.activate(socket, active, room, false);
  }

  private activate(
    socket: GameSocket,
    player: ActivePlayer,
    room: RoomRuntime,
    resumed: boolean,
  ): void {
    const now = this.now();
    this.clearJoinTimer(socket.id);
    this.activePlayers.set(player.playerId, player);
    this.socketPlayers.set(socket.id, player.playerId);
    this.rooms.activate(room, player.playerId);
    void socket.join(room.socketRoom);

    const freeRoamRegistration = room.freeRoam.registerPlayer(
      player.playerId,
      player.snapshot.nickname,
      now,
    );
    if (freeRoamRegistration) {
      this.queueFreeRoamDelta(room, freeRoamRegistration);
    }

    const before = room.race.getState();
    if (room.race.onPlayerAvailable(player.snapshot, now)) {
      const after = room.race.getState();
      this.observeRaceTransition(before, after);
      if (this.shouldApplyGridAfterEvent(after, now)) this.applyRaceGrid(room, now);
      this.broadcastRaceState(room);
    }
    const joined: WorldJoined = {
      selfId: player.playerId,
      resumeToken: player.resumeToken,
      resumed,
      worldId: this.config.worldId,
      roomCode: room.code,
      roomCapacity: this.rooms.capacity,
      serverTime: now,
      spawn: resumed
        ? {
            id: player.spawn.id,
            longitude: player.snapshot.longitude,
            latitude: player.snapshot.latitude,
            heading: player.snapshot.heading,
          }
        : { ...player.spawn },
      players: this.getNetworkSnapshots(room, now),
      race: room.race.getState(),
      freeRoam: room.freeRoam.getState(player.playerId, now),
    };
    socket.emit('world:joined', joined);
    this.metrics.recordActivity(resumed ? 'resumes' : 'joins');
    if (!resumed && this.config.freeRoamCollectiblesEnabled) {
      this.metrics.recordActivity('freeRoamSessions');
    }
  }

  private handlePlayerState(socket: GameSocket, rawState: unknown): void {
    const player = this.playerForSocket(socket);
    if (!player) return;
    const room = this.rooms.get(player.roomCode);
    if (!room) return;
    const now = this.now();
    if (!player.limiter.accept(now)) {
      if (now - player.lastRateErrorAt >= 1_000) {
        player.lastRateErrorAt = now;
        this.emitError(socket, 'RATE_LIMITED', 'Estás enviando actualizaciones demasiado rápido.', true);
      }
      return;
    }
    if (room.race.isControlLocked(player.playerId)) return;
    if (typeof rawState !== 'object' || rawState === null) {
      this.sendCorrection(socket, { reason: 'invalid', state: cloneSnapshot(player.snapshot) });
      return;
    }

    const previousCoordinate: [number, number] = [
      player.snapshot.longitude,
      player.snapshot.latitude,
    ];
    const result = validateMovement(
      {
        snapshot: player.snapshot,
        lastSequence: player.lastSequence,
        lastAcceptedAt: player.lastAcceptedAt,
        movementCreditMeters: player.movementCreditMeters,
      },
      rawState as PlayerStateInput,
      now,
    );
    if (result.kind === 'ignored') return;
    if (result.kind === 'corrected') {
      this.sendCorrection(socket, result.correction);
      return;
    }

    player.snapshot = result.snapshot;
    player.lastSequence = result.sequence;
    player.lastAcceptedAt = now;
    player.movementCreditMeters = result.movementCreditMeters;
    player.maximumObservedSpeedMps = Math.max(
      player.maximumObservedSpeedMps,
      Math.abs(result.snapshot.speed),
    );
    const before = room.race.getState();
    if (room.race.onPlayerMovement(player.snapshot, now, previousCoordinate)) {
      this.observeRaceTransition(before, room.race.getState());
      this.broadcastRaceState(room);
    }
    const freeRoamCapture = room.freeRoam.captureFirst(
      player.playerId,
      previousCoordinate,
      [player.snapshot.longitude, player.snapshot.latitude],
      !room.race.isSubscribed(player.playerId),
      now,
    );
    if (freeRoamCapture) {
      this.queueFreeRoamDelta(room, freeRoamCapture.delta);
      socket.emit('free-roam:award', freeRoamCapture.award);
      this.recordFreeRoamAward(player, freeRoamCapture.award);
    }
  }

  private handleRaceJoin(socket: GameSocket): void {
    const player = this.playerForSocket(socket);
    if (!player) return;
    const room = this.rooms.get(player.roomCode);
    if (!room) return;
    const now = this.now();
    const before = room.race.getState();
    const result = room.race.join(player.snapshot, now);
    if (result === 'full') {
      this.emitError(socket, 'RACE_FULL', 'La playlist de este paseo está llena.', true);
      return;
    }
    if (result === 'joined') {
      this.metrics.recordActivity('playlistJoined');
      const freeRoamDelta = room.freeRoam.closeStreak(player.playerId, now);
      if (freeRoamDelta) this.queueFreeRoamDelta(room, freeRoamDelta);
      const after = room.race.getState();
      this.observeRaceTransition(before, after);
      if (this.shouldApplyGridAfterEvent(after, now)) this.applyRaceGrid(room, now);
      this.broadcastRaceState(room);
    }
  }

  private handleRaceLeave(socket: GameSocket): void {
    const player = this.playerForSocket(socket);
    if (!player) return;
    const room = this.rooms.get(player.roomCode);
    if (!room) return;
    const now = this.now();
    const before = room.race.getState();
    if (room.race.leave(player.playerId, now)) {
      this.metrics.recordActivity('playlistLeft');
      const after = room.race.getState();
      this.observeRaceTransition(before, after);
      if (this.shouldApplyGridAfterEvent(after, now)) this.applyRaceGrid(room, now);
      this.broadcastRaceState(room);
    }
  }

  private handleSocialAction(socket: GameSocket, rawAction: unknown): void {
    const player = this.playerForSocket(socket);
    if (!player) return;
    const action = parseSocialAction(rawAction);
    if (!action) {
      this.metrics.recordActivity('socialRejected');
      return;
    }
    const now = this.now();
    const lastSent = action.kind === 'horn' ? player.lastHornAt : player.lastQuickMessageAt;
    const cooldown =
      action.kind === 'horn'
        ? SOCIAL_CONFIG.hornCooldownMs
        : SOCIAL_CONFIG.quickMessageCooldownMs;
    if (now - lastSent < cooldown) {
      this.metrics.recordActivity('socialRejected');
      return;
    }
    if (action.kind === 'horn') player.lastHornAt = now;
    else player.lastQuickMessageAt = now;

    const room = this.rooms.get(player.roomCode);
    if (!room) return;
    const signal = {
      signalId: this.signalIdFactory(),
      playerId: player.playerId,
      action,
      serverTime: now,
      expiresAt:
        now +
        (action.kind === 'horn'
          ? SOCIAL_CONFIG.hornTtlMs
          : SOCIAL_CONFIG.quickMessageTtlMs),
    };
    for (const recipientId of room.activePlayerIds) {
      const recipient = this.activePlayers.get(recipientId);
      if (
        recipient &&
        distanceMeters(
          [player.snapshot.longitude, player.snapshot.latitude],
          [recipient.snapshot.longitude, recipient.snapshot.latitude],
        ) <= SOCIAL_CONFIG.proximityMeters
      ) {
        this.io.to(recipient.socketId).emit('social:signal', signal);
      }
    }
    this.metrics.recordActivity('socialSignals');
  }

  private handleClientMetric(socket: GameSocket, rawMetric: unknown): void {
    const player = this.playerForSocket(socket);
    if (!player) return;
    const metric = parseClientMetric(rawMetric);
    if (!metric) return;
    if (player.device !== null && player.device !== metric.device) return;
    if (player.device === null) player.device = metric.device;
    const key = clientMetricDeduplicationKey(metric);
    if (player.seenMetricKeys.has(key)) return;
    player.seenMetricKeys.add(key);
    this.metrics.recordClient(metric, player.entryOccupancy);
  }

  private handleDisconnect(socket: GameSocket): void {
    this.connectedSockets.delete(socket.id);
    this.clearJoinTimer(socket.id);
    const playerId = this.socketPlayers.get(socket.id);
    if (!playerId) return;
    const player = this.activePlayers.get(playerId);
    this.socketPlayers.delete(socket.id);
    if (!player) return;
    this.activePlayers.delete(playerId);
    const room = this.rooms.get(player.roomCode);
    if (!room) return;
    const expiresAt = this.now() + this.config.resumeTtlMs;
    this.sessions.set(player.resumeToken, {
      playerId: player.playerId,
      roomCode: player.roomCode,
      profile: player.profile,
      resumeToken: player.resumeToken,
      spawn: player.spawn,
      snapshot: cloneSnapshot(player.snapshot),
      lastSequence: player.lastSequence,
      lastAcceptedAt: player.lastAcceptedAt,
      movementCreditMeters: player.movementCreditMeters,
      lastHornAt: player.lastHornAt,
      lastQuickMessageAt: player.lastQuickMessageAt,
      seenMetricKeys: new Set(player.seenMetricKeys),
      entryOccupancy: player.entryOccupancy,
      device: player.device,
      maximumObservedSpeedMps: player.maximumObservedSpeedMps,
      hasFreeRoamCollected: player.hasFreeRoamCollected,
      expiresAt,
    });
    this.rooms.detach(room, playerId);
    socket.to(room.socketRoom).emit('player:left', playerId);
    this.metrics.recordActivity('disconnects');
  }

  private cleanupExpiredSessions(now: number): void {
    for (const session of [...this.sessions.values()]) {
      if (session.expiresAt > now) continue;
      this.expireSession(session, now);
    }
  }

  private expireSession(session: DetachedSession, now: number): void {
    if (!this.sessions.delete(session.resumeToken)) return;
    if (session.device) {
      this.metrics.recordSessionMaximumSpeed(
        session.device,
        session.maximumObservedSpeedMps,
        MAX_PLAYER_SPEED_MPS,
      );
    }
    const room = this.rooms.get(session.roomCode);
    if (!room) return;
    const freeRoamBestStreak = room.freeRoam.getPlayerBestStreak(session.playerId);
    if (freeRoamBestStreak !== null) {
      this.metrics.recordFreeRoamBestStreak(freeRoamBestStreak);
    }
    const freeRoamDelta = room.freeRoam.removePlayer(session.playerId, now);
    const version = room.race.version;
    const before = room.race.getState();
    room.race.removePlayer(session.playerId, now);
    const after = room.race.getState();
    this.observeRaceTransition(before, after);
    this.rooms.release(room, session.playerId);
    if (!this.rooms.get(room.code)) {
      this.disposeGuideManager(room.code);
      this.disposeFreeRoamRoom(room.code);
      return;
    }
    if (this.rooms.get(room.code)) {
      if (freeRoamDelta) this.queueFreeRoamDelta(room, freeRoamDelta);
      if (this.shouldApplyGridAfterEvent(after, now)) this.applyRaceGrid(room, now);
      if (room.race.version !== version) this.broadcastRaceState(room);
    }
  }

  private playerForSocket(socket: GameSocket): ActivePlayer | null {
    const playerId = this.socketPlayers.get(socket.id);
    const player = playerId ? this.activePlayers.get(playerId) : undefined;
    if (!player) {
      this.emitError(socket, 'NOT_JOINED', 'Primero debes ingresar al mundo.', true);
      return null;
    }
    return player;
  }

  private publicPlayerMap(room: RoomRuntime): Map<string, PlayerSnapshot> {
    return new Map(
      [...room.activePlayerIds]
        .map((playerId) => this.activePlayers.get(playerId))
        .filter((player): player is ActivePlayer => player !== undefined)
        .map((player) => [player.playerId, cloneSnapshot(player.snapshot)]),
    );
  }

  private freeRoamHumans(room: RoomRuntime): FreeRoamHuman[] {
    return [...room.activePlayerIds]
      .map((playerId) => this.activePlayers.get(playerId))
      .filter((player): player is ActivePlayer => player !== undefined)
      .map((player) => ({
        playerId: player.playerId,
        actorType: 'human',
        nickname: player.snapshot.nickname,
        longitude: player.snapshot.longitude,
        latitude: player.snapshot.latitude,
        subscribedToPlaylist: room.race.isSubscribed(player.playerId),
      }));
  }

  private getHumanSnapshots(room: RoomRuntime, serverTime: number): PlayerSnapshot[] {
    return [...room.activePlayerIds]
      .map((playerId) => this.activePlayers.get(playerId))
      .filter((player): player is ActivePlayer => player !== undefined)
      .map((player) => ({ ...player.snapshot, serverTime }));
  }

  private getOccupiedSnapshots(room: RoomRuntime, serverTime: number): PlayerSnapshot[] {
    const active = this.getHumanSnapshots(room, serverTime);
    const reserved = [...this.sessions.values()]
      .filter((session) => session.roomCode === room.code)
      .map((session) => ({ ...session.snapshot, serverTime }));
    return [...active, ...reserved];
  }

  private getNetworkSnapshots(room: RoomRuntime, serverTime: number): PlayerSnapshot[] {
    const humans = this.getHumanSnapshots(room, serverTime);
    const guides = this.guideManagers.get(room.code)?.snapshots(serverTime) ?? [];
    return [...humans, ...guides];
  }

  private reconcileGuides(
    room: RoomRuntime,
    humans: readonly PlayerSnapshot[],
    availableGlobalSlots: number,
    targetLimit: number,
    now: number,
  ): GuideManager | null {
    if (!this.config.guidesEnabled) return null;
    let manager = this.guideManagers.get(room.code);
    if (!manager && humans.length > 0) {
      manager = new GuideManager({
        routes: this.guideRoutes,
        now: this.now,
        adjustmentIntervalMs: this.guideAdjustmentIntervalMs,
        movementIntervalMs: this.guideMovementIntervalMs,
      });
      this.guideManagers.set(room.code, manager);
    }
    if (!manager) return null;

    manager.advance(now);
    const change = manager.reconcile(humans, availableGlobalSlots, now, targetLimit);
    for (const _addition of change.added) this.metrics.recordActivity('guideAdded');
    for (const _removedId of change.removed) this.metrics.recordActivity('guideRemoved');
    manager.pruneGreetedHumans(
      new Set([...room.activePlayerIds, ...room.reservedPlayerIds]),
    );
    return manager;
  }

  private sendGuideGreetings(
    room: RoomRuntime,
    manager: GuideManager,
    humans: readonly PlayerSnapshot[],
    allocatedGuideCount: number,
    now: number,
  ): void {
    if (allocatedGuideCount <= 0) return;
    const guide = manager.snapshots(now)[0];
    if (!guide) return;
    for (const playerId of manager.ungreetedHumanIds(humans)) {
      const recipient = this.activePlayers.get(playerId);
      if (!recipient || recipient.roomCode !== room.code) continue;
      if (!recipient.seenMetricKeys.has('map-ready')) continue;
      const signal: SocialSignal = {
        signalId: this.signalIdFactory(),
        playerId: guide.playerId,
        action: { kind: 'quick-message', messageId: 'hello' },
        serverTime: now,
        expiresAt: now + SOCIAL_CONFIG.quickMessageTtlMs,
      };
      this.io.to(recipient.socketId).emit('social:signal', signal);
      manager.markGreeted(playerId);
      this.metrics.recordActivity('guideGreetings');
    }
  }

  private activeGuideCount(): number {
    let count = 0;
    for (const manager of this.guideManagers.values()) count += manager.size;
    return count;
  }

  private cleanupOrphanedGuideManagers(): void {
    for (const roomCode of this.guideManagers.keys()) {
      if (this.rooms.get(roomCode)) continue;
      this.disposeGuideManager(roomCode);
    }
    for (const roomCode of this.pendingFreeRoamDeltas.keys()) {
      if (!this.rooms.get(roomCode)) this.disposeFreeRoamRoom(roomCode);
    }
    for (const roomCode of this.lastFreeRoamDeltaAt.keys()) {
      if (!this.rooms.get(roomCode)) this.disposeFreeRoamRoom(roomCode);
    }
  }

  private disposeGuideManager(roomCode: string): void {
    const manager = this.guideManagers.get(roomCode);
    if (!manager) return;
    for (const _removedId of manager.clear()) this.metrics.recordActivity('guideRemoved');
    this.guideManagers.delete(roomCode);
  }

  private disposeFreeRoamRoom(roomCode: string): void {
    this.pendingFreeRoamDeltas.delete(roomCode);
    this.lastFreeRoamDeltaAt.delete(roomCode);
  }

  private emitError(
    socket: GameSocket,
    code: SystemError['code'],
    message: string,
    recoverable: boolean,
  ): void {
    socket.emit('system:error', { code, message, recoverable });
  }

  private sendCorrection(socket: GameSocket, correction: PlayerCorrection): void {
    const metric = {
      bounds: 'correctionsBounds',
      speed: 'correctionsSpeed',
      displacement: 'correctionsDisplacement',
      invalid: 'correctionsInvalid',
    } as const;
    this.metrics.recordActivity(metric[correction.reason]);
    socket.emit('player:correction', correction);
  }

  private broadcastRaceState(room: RoomRuntime): void {
    this.io.to(room.socketRoom).emit('race:state', room.race.getState());
  }

  private queueFreeRoamDelta(room: RoomRuntime, delta: FreeRoamDelta): void {
    const existing = this.pendingFreeRoamDeltas.get(room.code);
    if (existing && delta.revision < existing.revision) return;
    const pending: PendingFreeRoamDelta = existing ?? {
      revision: delta.revision,
      serverTime: delta.serverTime,
      standings: [],
      pickupOperations: new Map(),
    };
    for (const pickupId of delta.removedPickupIds) {
      pending.pickupOperations.delete(pickupId);
      pending.pickupOperations.set(pickupId, null);
    }
    for (const pickup of delta.upsertedPickups) {
      pending.pickupOperations.delete(pickup.pickupId);
      pending.pickupOperations.set(pickup.pickupId, { ...pickup });
    }
    pending.revision = delta.revision;
    pending.serverTime = delta.serverTime;
    pending.standings = delta.standings.map((standing) => ({ ...standing }));
    this.pendingFreeRoamDeltas.set(room.code, pending);
  }

  private flushFreeRoamDelta(room: RoomRuntime, now: number): void {
    const pending = this.pendingFreeRoamDeltas.get(room.code);
    if (!pending) return;
    const lastSentAt = this.lastFreeRoamDeltaAt.get(room.code);
    if (
      lastSentAt !== undefined &&
      now - lastSentAt < FREE_ROAM_DELTA_INTERVAL_MS
    ) {
      return;
    }
    const upsertedPickups: FreeRoamPickup[] = [];
    const removedPickupIds: string[] = [];
    for (const [pickupId, operation] of pending.pickupOperations) {
      if (operation) upsertedPickups.push({ ...operation });
      else removedPickupIds.push(pickupId);
    }
    this.io.to(room.socketRoom).emit('free-roam:delta', {
      revision: pending.revision,
      serverTime: pending.serverTime,
      upsertedPickups,
      removedPickupIds,
      standings: pending.standings.map((standing) => ({ ...standing })),
    });
    this.pendingFreeRoamDeltas.delete(room.code);
    this.lastFreeRoamDeltaAt.set(room.code, now);
  }

  private recordFreeRoamAward(player: ActivePlayer, award: FreeRoamAward): void {
    this.metrics.recordActivity(
      award.kind === 'rare' ? 'freeRoamRareCollected' : 'freeRoamCommonCollected',
    );
    if (!player.hasFreeRoamCollected) {
      player.hasFreeRoamCollected = true;
      this.metrics.recordActivity('freeRoamFirstCollects');
    }
    if (award.milestone) {
      this.metrics.recordActivity(`freeRoamStreak${award.milestone}`);
    }
  }

  private shouldApplyGridAfterEvent(state: RaceState, now: number): boolean {
    return (
      state.status === 'countdown' &&
      state.gridLocksAt !== null &&
      now < state.gridLocksAt
    );
  }

  private applyRaceGrid(room: RoomRuntime, now: number): void {
    for (const placement of room.race.getReadyGridPlacements()) {
      const player = this.activePlayers.get(placement.playerId);
      if (!player || player.roomCode !== room.code) continue;
      player.snapshot = {
        ...player.snapshot,
        longitude: placement.longitude,
        latitude: placement.latitude,
        heading: placement.heading,
        speed: 0,
        serverTime: now,
      };
      player.lastAcceptedAt = now;
      player.movementCreditMeters = INITIAL_MOVEMENT_CREDIT_METERS;
      const socket = this.io.sockets.sockets.get(player.socketId);
      if (socket) {
        socket.emit('player:correction', {
          reason: 'displacement',
          state: cloneSnapshot(player.snapshot),
        });
      }
    }
  }

  private observeRaceTransition(before: RaceState, after: RaceState): void {
    if (before.status === 'countdown' && after.status === 'running') {
      this.metrics.recordActivity('racesStarted');
    }
    const previousStatuses = new Map(
      before.participants.map((participant) => [participant.playerId, participant.status]),
    );
    for (const participant of after.participants) {
      const previous = previousStatuses.get(participant.playerId);
      if (participant.status === 'finished' && previous !== 'finished') {
        this.metrics.recordActivity('raceFinishes');
      } else if (participant.status === 'dnf' && previous !== 'dnf') {
        this.metrics.recordActivity('raceDnfs');
      }
    }
  }

  private operationalAggregate(): OperationalAggregate {
    const occupancies = this.rooms.rooms.map((room) => this.rooms.occupancy(room));
    const total = occupancies.reduce((sum, occupancy) => sum + occupancy, 0);
    return {
      rooms: this.rooms.size,
      players: this.activePlayers.size,
      reservedSessions: this.sessions.size,
      occupancyMinimum: occupancies.length > 0 ? Math.min(...occupancies) : 0,
      occupancyMaximum: occupancies.length > 0 ? Math.max(...occupancies) : 0,
      occupancyAverage: occupancies.length > 0 ? total / occupancies.length : 0,
    };
  }

  private clearJoinTimer(socketId: string): void {
    const timer = this.joinTimers.get(socketId);
    if (timer) clearTimeout(timer);
    this.joinTimers.delete(socketId);
  }
}
