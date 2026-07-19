import { randomBytes, randomUUID } from 'node:crypto';
import type { Server, Socket } from 'socket.io';
import type {
  ClientToServerEvents,
  JoinProfile,
  PlayerSnapshot,
  PlayerStateInput,
  ServerToClientEvents,
  SpawnPoint,
  SystemError,
  WorldJoined,
} from '../shared/contracts.js';
import type { ServerConfig } from './config.js';
import type { Logger } from './logger.js';
import { validateMovement } from './movement.js';
import { RaceManager, type RaceManagerOptions } from './race.js';
import { SlidingWindowRateLimiter } from './rate-limit.js';
import { parseJoinProfile } from './sanitize.js';
import { selectSpawnPoint } from './spawn.js';

type GameServer = Server<ClientToServerEvents, ServerToClientEvents>;
type GameSocket = Socket<ClientToServerEvents, ServerToClientEvents>;
const JOINED_PLAYERS_ROOM = 'world:san-salvador:joined';
const DEFAULT_JOIN_TIMEOUT_MS = 10_000;
const INITIAL_MOVEMENT_CREDIT_METERS = 5;

interface ActivePlayer {
  playerId: string;
  socketId: string;
  profile: Omit<JoinProfile, 'resumeToken'>;
  resumeToken: string;
  spawn: SpawnPoint;
  snapshot: PlayerSnapshot;
  lastSequence: number;
  lastAcceptedAt: number;
  movementCreditMeters: number;
  limiter: SlidingWindowRateLimiter;
  lastRateErrorAt: number;
}

interface DetachedSession {
  playerId: string;
  profile: Omit<JoinProfile, 'resumeToken'>;
  resumeToken: string;
  spawn: SpawnPoint;
  snapshot: PlayerSnapshot;
  lastSequence: number;
  lastAcceptedAt: number;
  movementCreditMeters: number;
  expiresAt: number;
}

export interface GameWorldOptions {
  now?: () => number;
  random?: () => number;
  playerIdFactory?: () => string;
  tokenFactory?: () => string;
  race?: RaceManagerOptions;
  joinTimeoutMs?: number;
}

export interface WorldHealth {
  ok: true;
  worldId: string;
  players: number;
  capacity: number;
  connections: number;
  uptimeSeconds: number;
}

function publicProfile(profile: JoinProfile): Omit<JoinProfile, 'resumeToken'> {
  return {
    nickname: profile.nickname,
    body: profile.body,
    color: profile.color,
  };
}

function cloneSnapshot(snapshot: PlayerSnapshot): PlayerSnapshot {
  return { ...snapshot };
}

export class GameWorld {
  readonly race: RaceManager;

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
  private readonly joinTimeoutMs: number;

  constructor(
    private readonly io: GameServer,
    private readonly config: ServerConfig,
    private readonly logger: Logger,
    options: GameWorldOptions = {},
  ) {
    this.now = options.now ?? Date.now;
    this.random = options.random ?? Math.random;
    this.playerIdFactory = options.playerIdFactory ?? randomUUID;
    this.tokenFactory =
      options.tokenFactory ?? (() => randomBytes(24).toString('base64url'));
    this.joinTimeoutMs = Math.max(100, options.joinTimeoutMs ?? DEFAULT_JOIN_TIMEOUT_MS);
    this.race = new RaceManager(options.race);
    this.startedAt = this.now();
  }

  attach(socket: GameSocket): void {
    if (this.connectedSockets.size >= this.config.maxPlayers) {
      const rejectionTimer = setTimeout(() => {
        if (!socket.connected) return;
        this.emitError(socket, 'SERVER_FULL', 'El mundo está lleno. Intenta de nuevo pronto.', true);
        socket.disconnect(true);
      }, 25);
      rejectionTimer.unref();
      return;
    }
    this.connectedSockets.add(socket.id);
    const joinTimer = setTimeout(() => {
      if (this.socketPlayers.has(socket.id) || !socket.connected) return;
      this.emitError(
        socket,
        'NOT_JOINED',
        'La sesión de ingreso expiró. Vuelve a conectarte para jugar.',
        true,
      );
      socket.disconnect(true);
    }, this.joinTimeoutMs);
    joinTimer.unref();
    this.joinTimers.set(socket.id, joinTimer);
    socket.on('world:join', (profile) => this.handleJoin(socket, profile as unknown));
    socket.on('player:state', (state) => this.handlePlayerState(socket, state as unknown));
    socket.on('race:join', () => this.handleRaceJoin(socket));
    socket.on('race:leave', () => this.handleRaceLeave(socket));
    socket.on('disconnect', () => this.handleDisconnect(socket));
  }

  tick(): void {
    const now = this.now();
    this.cleanupExpiredSessions(now);
    const raceChanged = this.race.advance(now, this.publicPlayerMap());
    if (raceChanged) {
      if (this.race.getState().status === 'countdown') this.applyRaceGrid(now);
      this.broadcastRaceState();
    }
    this.io.to(JOINED_PLAYERS_ROOM).emit('world:snapshot', {
      serverTime: now,
      players: this.getSnapshots(now),
    });
  }

  getHealth(): WorldHealth {
    return {
      ok: true,
      worldId: this.config.worldId,
      players: this.activePlayers.size,
      capacity: this.config.maxPlayers,
      connections: this.connectedSockets.size,
      uptimeSeconds: Math.max(0, Math.floor((this.now() - this.startedAt) / 1_000)),
    };
  }

  private handleJoin(socket: GameSocket, rawProfile: unknown): void {
    if (this.socketPlayers.has(socket.id)) {
      this.emitError(socket, 'INVALID_STATE', 'Ya ingresaste a este mundo.', true);
      return;
    }
    const profile = parseJoinProfile(rawProfile);
    if (!profile) {
      this.emitError(
        socket,
        'INVALID_PROFILE',
        'Revisa el apodo, la carrocería y el color.',
        true,
      );
      return;
    }

    const now = this.now();
    this.cleanupExpiredSessions(now);
    if (this.activePlayers.size >= this.config.maxPlayers) {
      this.emitError(socket, 'SERVER_FULL', 'El mundo está lleno. Intenta de nuevo pronto.', true);
      return;
    }
    const resumable = profile.resumeToken
      ? this.sessions.get(profile.resumeToken)
      : undefined;
    if (resumable && resumable.expiresAt > now) {
      this.sessions.delete(resumable.resumeToken);
      const token = this.tokenFactory();
      const active: ActivePlayer = {
        ...resumable,
        profile: publicProfile(profile),
        socketId: socket.id,
        resumeToken: token,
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
      };
      this.activate(socket, active, true);
      return;
    }

    const spawn = selectSpawnPoint(this.getSnapshots(now), this.random);
    const playerId = this.playerIdFactory();
    const token = this.tokenFactory();
    const snapshot: PlayerSnapshot = {
      playerId,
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
      profile: publicProfile(profile),
      resumeToken: token,
      spawn,
      snapshot,
      lastSequence: -1,
      lastAcceptedAt: now,
      movementCreditMeters: INITIAL_MOVEMENT_CREDIT_METERS,
      limiter: new SlidingWindowRateLimiter(15),
      lastRateErrorAt: 0,
    };
    this.activate(socket, active, false);
  }

  private activate(socket: GameSocket, player: ActivePlayer, resumed: boolean): void {
    this.clearJoinTimer(socket.id);
    this.activePlayers.set(player.playerId, player);
    this.socketPlayers.set(socket.id, player.playerId);
    void socket.join(JOINED_PLAYERS_ROOM);
    const joined: WorldJoined = {
      selfId: player.playerId,
      resumeToken: player.resumeToken,
      resumed,
      worldId: this.config.worldId,
      serverTime: this.now(),
      spawn: resumed
        ? {
            id: player.spawn.id,
            longitude: player.snapshot.longitude,
            latitude: player.snapshot.latitude,
            heading: player.snapshot.heading,
          }
        : { ...player.spawn },
      players: this.getSnapshots(this.now()),
      race: this.race.getState(),
    };
    socket.emit('world:joined', joined);
    this.logger.info(resumed ? 'player_resumed' : 'player_joined', {
      playerId: player.playerId,
      players: this.activePlayers.size,
    });
  }

  private handlePlayerState(socket: GameSocket, rawState: unknown): void {
    const player = this.playerForSocket(socket);
    if (!player) return;
    const now = this.now();
    if (!player.limiter.accept(now)) {
      if (now - player.lastRateErrorAt >= 1_000) {
        player.lastRateErrorAt = now;
        this.emitError(
          socket,
          'RATE_LIMITED',
          'Estás enviando actualizaciones demasiado rápido.',
          true,
        );
      }
      return;
    }
    if (this.race.isControlLocked(player.playerId)) {
      socket.emit('player:correction', {
        reason: 'invalid',
        state: cloneSnapshot(player.snapshot),
      });
      return;
    }
    if (typeof rawState !== 'object' || rawState === null) {
      socket.emit('player:correction', {
        reason: 'invalid',
        state: cloneSnapshot(player.snapshot),
      });
      return;
    }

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
      socket.emit('player:correction', result.correction);
      return;
    }

    player.snapshot = result.snapshot;
    player.lastSequence = result.sequence;
    player.lastAcceptedAt = now;
    player.movementCreditMeters = result.movementCreditMeters;
    if (this.race.onPlayerMovement(player.snapshot, now)) {
      this.broadcastRaceState();
    }
  }

  private handleRaceJoin(socket: GameSocket): void {
    const player = this.playerForSocket(socket);
    if (!player) return;
    const result = this.race.join(player.snapshot, this.now());
    if (result === 'full') {
      this.emitError(socket, 'RACE_FULL', 'El sprint ya tiene ocho participantes.', true);
      return;
    }
    if (result === 'too-far') {
      this.emitError(
        socket,
        'RACE_LOCKED',
        'Acércate a la salida del sprint para unirte.',
        true,
      );
      return;
    }
    if (result === 'joined') {
      if (this.race.getState().status === 'countdown') this.applyRaceGrid(this.now());
      this.broadcastRaceState();
    }
  }

  private handleRaceLeave(socket: GameSocket): void {
    const player = this.playerForSocket(socket);
    if (!player) return;
    if (this.race.leave(player.playerId, this.now())) {
      if (this.race.getState().status === 'countdown') this.applyRaceGrid(this.now());
      this.broadcastRaceState();
    }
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
    const expiresAt = this.now() + this.config.resumeTtlMs;
    this.sessions.set(player.resumeToken, {
      playerId: player.playerId,
      profile: player.profile,
      resumeToken: player.resumeToken,
      spawn: player.spawn,
      snapshot: cloneSnapshot(player.snapshot),
      lastSequence: player.lastSequence,
      lastAcceptedAt: player.lastAcceptedAt,
      movementCreditMeters: player.movementCreditMeters,
      expiresAt,
    });
    socket.to(JOINED_PLAYERS_ROOM).emit('player:left', playerId);
    this.logger.info('player_disconnected', {
      playerId,
      resumeUntil: expiresAt,
      players: this.activePlayers.size,
    });
  }

  private cleanupExpiredSessions(now: number): void {
    let raceChanged = false;
    for (const [token, session] of this.sessions) {
      if (session.expiresAt > now) continue;
      this.sessions.delete(token);
      const version = this.race.version;
      this.race.removePlayer(session.playerId, now);
      raceChanged ||= this.race.version !== version;
    }
    if (raceChanged) {
      if (this.race.getState().status === 'countdown') this.applyRaceGrid(now);
      this.broadcastRaceState();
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

  private publicPlayerMap(): Map<string, PlayerSnapshot> {
    return new Map(
      [...this.activePlayers].map(([playerId, player]) => [
        playerId,
        cloneSnapshot(player.snapshot),
      ]),
    );
  }

  private getSnapshots(serverTime: number): PlayerSnapshot[] {
    return [...this.activePlayers.values()].map((player) => ({
      ...player.snapshot,
      serverTime,
    }));
  }

  private emitError(
    socket: GameSocket,
    code: SystemError['code'],
    message: string,
    recoverable: boolean,
  ): void {
    socket.emit('system:error', { code, message, recoverable });
  }

  private broadcastRaceState(): void {
    this.io.to(JOINED_PLAYERS_ROOM).emit('race:state', this.race.getState());
  }

  private applyRaceGrid(now: number): void {
    for (const placement of this.race.getReadyGridPlacements()) {
      const player = this.activePlayers.get(placement.playerId);
      if (!player) continue;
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
      this.io.to(player.socketId).emit('player:correction', {
        reason: 'displacement',
        state: cloneSnapshot(player.snapshot),
      });
    }
  }

  private clearJoinTimer(socketId: string): void {
    const timer = this.joinTimers.get(socketId);
    if (timer) clearTimeout(timer);
    this.joinTimers.delete(socketId);
  }
}
