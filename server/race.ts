import { randomUUID } from 'node:crypto';
import type {
  PlayerSnapshot,
  RaceGate,
  RaceParticipant,
  RaceStanding,
  RaceState,
  RaceStatus,
  RaceRouteId,
} from '../shared/contracts.js';
import {
  distanceMeters,
  moveCoordinate,
  normalizeHeading,
  toRadians,
} from '../shared/geo.js';
import {
  RACE_CONFIG,
  RACE_GATES,
  RACE_ROUTES,
  type RaceRouteDefinition,
} from '../shared/world.js';

export interface RaceTiming {
  countdownMs: number;
  timeLimitMs: number;
  resultsMs: number;
}

export interface RaceManagerOptions {
  routes?: readonly RaceRouteDefinition[];
  gates?: readonly RaceGate[];
  timing?: Partial<RaceTiming>;
  maxParticipants?: number;
  corridorToleranceMeters?: number;
  gridLockLeadMs?: number;
  initialRouteIndex?: number;
  idFactory?: () => string;
  random?: () => number;
}

export type RaceJoinResult = 'joined' | 'already' | 'full' | 'too-far';

type PublicPlayer = Pick<
  PlayerSnapshot,
  'playerId' | 'nickname' | 'longitude' | 'latitude'
>;

export interface RaceGridPlacement {
  gridPosition: number;
  longitude: number;
  latitude: number;
  heading: number;
}

interface SessionBest {
  nickname: string;
  timeMs: number;
}

const OFF_CORRIDOR_GRACE_MS = 3_000;
const STALLED_GRID_GRACE_MS = 250;

function cloneParticipant(participant: RaceParticipant): RaceParticipant {
  return { ...participant };
}

function cloneRoute(route: RaceRouteDefinition): RaceRouteDefinition {
  return {
    ...route,
    gates: route.gates.map((gate) => ({
      ...gate,
      center: [...gate.center] as [number, number],
    })),
  };
}

function bearingDegrees(start: [number, number], end: [number, number]): number {
  const startLatitude = toRadians(start[1]);
  const endLatitude = toRadians(end[1]);
  const longitudeDelta = toRadians(end[0] - start[0]);
  const y = Math.sin(longitudeDelta) * Math.cos(endLatitude);
  const x =
    Math.cos(startLatitude) * Math.sin(endLatitude) -
    Math.sin(startLatitude) * Math.cos(endLatitude) * Math.cos(longitudeDelta);
  return normalizeHeading((Math.atan2(y, x) * 180) / Math.PI);
}

export function createRaceGrid(
  gates: readonly RaceGate[] = RACE_GATES,
  positions = RACE_CONFIG.maxParticipants,
): RaceGridPlacement[] {
  if (gates.length < 2) throw new Error('A race grid requires the first two gates');
  const startGate = gates[0]!;
  const heading = bearingDegrees(startGate.center, gates[1]!.center);
  const safeRadius = Math.max(4, startGate.radiusMeters);
  const nearestRow = Math.min(5, safeRadius * 0.25);
  const farthestRow = Math.max(nearestRow, safeRadius * 0.72);
  const rowCount = Math.max(1, Math.ceil(positions / 2));
  const rowSpacing = rowCount > 1 ? (farthestRow - nearestRow) / (rowCount - 1) : 0;
  const lateralOffset = Math.min(2.5, safeRadius * 0.12);

  return Array.from({ length: positions }, (_, index) => {
    const row = Math.floor(index / 2);
    const side = index % 2 === 0 ? -1 : 1;
    const behind = moveCoordinate(
      startGate.center,
      normalizeHeading(heading + 180),
      nearestRow + row * rowSpacing,
    );
    const coordinate = moveCoordinate(
      behind,
      normalizeHeading(heading + side * 90),
      lateralOffset,
    );
    return {
      gridPosition: index + 1,
      longitude: coordinate[0],
      latitude: coordinate[1],
      heading,
    };
  });
}

function projectToLocalMeters(
  coordinate: [number, number],
  referenceLatitude: number,
): [number, number] {
  const earthRadius = 6_371_000;
  return [
    earthRadius * toRadians(coordinate[0]) * Math.cos(toRadians(referenceLatitude)),
    earthRadius * toRadians(coordinate[1]),
  ];
}

function distanceToSegmentMeters(
  point: [number, number],
  start: [number, number],
  end: [number, number],
): number {
  const referenceLatitude = (point[1] + start[1] + end[1]) / 3;
  const p = projectToLocalMeters(point, referenceLatitude);
  const a = projectToLocalMeters(start, referenceLatitude);
  const b = projectToLocalMeters(end, referenceLatitude);
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lengthSquared = dx * dx + dy * dy;
  if (lengthSquared === 0) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  const t = Math.min(
    1,
    Math.max(0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lengthSquared),
  );
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

export function distanceToRaceCorridorMeters(
  coordinate: [number, number],
  gates: readonly RaceGate[] = RACE_GATES,
): number {
  if (gates.length === 0) return Number.POSITIVE_INFINITY;
  if (gates.length === 1) return distanceMeters(coordinate, gates[0]!.center);
  let minimum = Number.POSITIVE_INFINITY;
  for (let index = 1; index < gates.length; index += 1) {
    minimum = Math.min(
      minimum,
      distanceToSegmentMeters(coordinate, gates[index - 1]!.center, gates[index]!.center),
    );
  }
  return minimum;
}

export class RaceManager {
  readonly timing: RaceTiming;
  readonly maxParticipants: number;
  readonly gridLockLeadMs: number;

  private readonly routes: RaceRouteDefinition[];
  private routeIndex: number;
  private status: RaceStatus = 'open';
  private raceId: string | null = null;
  private roundNumber = 0;
  private current: RaceParticipant[] = [];
  private queued: RaceParticipant[] = [];
  private readonly subscribed = new Set<string>();
  private startsAt: number | null = null;
  private gridLocksAt: number | null = null;
  private deadlineAt: number | null = null;
  private resultsUntil: number | null = null;
  private gridFinalized = false;
  private readonly offCorridorSince = new Map<string, number>();
  private readonly sessionBests = new Map<RaceRouteId, Map<string, SessionBest>>();
  private readonly idFactory: () => string;
  private readonly random: () => number;
  private revision = 0;

  constructor(options: RaceManagerOptions = {}) {
    const routes = options.routes?.length
      ? options.routes
      : options.gates
        ? [
            {
              ...RACE_ROUTES[0]!,
              gates: options.gates.map((gate) => ({
                ...gate,
                center: [...gate.center] as [number, number],
              })),
              corridorToleranceMeters:
                options.corridorToleranceMeters ?? RACE_CONFIG.corridorToleranceMeters,
            },
          ]
        : RACE_ROUTES;
    this.routes = routes.map(cloneRoute);
    if (this.routes.some((route) => route.gates.length < 2)) {
      throw new Error('Every race route requires at least two gates');
    }
    const requestedRoute = options.initialRouteIndex ?? 0;
    this.routeIndex = Math.min(
      this.routes.length - 1,
      Math.max(0, Math.trunc(requestedRoute)),
    );
    this.timing = {
      countdownMs: options.timing?.countdownMs ?? RACE_CONFIG.countdownMs,
      timeLimitMs: options.timing?.timeLimitMs ?? RACE_CONFIG.timeLimitMs,
      resultsMs: options.timing?.resultsMs ?? RACE_CONFIG.resultsMs,
    };
    this.maxParticipants = options.maxParticipants ?? RACE_CONFIG.maxParticipants;
    this.gridLockLeadMs = Math.max(
      0,
      options.gridLockLeadMs ?? RACE_CONFIG.gridLockLeadMs,
    );
    this.idFactory = options.idFactory ?? randomUUID;
    this.random = options.random ?? Math.random;
  }

  get version(): number {
    return this.revision;
  }

  get gates(): RaceGate[] {
    return this.activeRoute.gates;
  }

  get corridorToleranceMeters(): number {
    return this.activeRoute.corridorToleranceMeters;
  }

  isSubscribed(playerId: string): boolean {
    return this.subscribed.has(playerId);
  }

  isControlLocked(playerId: string): boolean {
    return (
      this.status === 'countdown' &&
      this.current.some(
        (participant) => participant.playerId === playerId && participant.status === 'ready',
      )
    );
  }

  getState(): RaceState {
    const route = this.activeRoute;
    return {
      modeId: RACE_CONFIG.modeId,
      routeId: route.id,
      routeName: route.name,
      routeLengthMeters: route.lengthMeters,
      nextRouteId: this.nextRoute.id,
      roundNumber: this.roundNumber,
      raceId: this.raceId,
      status: this.status,
      participants: [...this.current, ...this.queued].map(cloneParticipant),
      gates: route.gates.map((gate) => ({
        ...gate,
        center: [...gate.center] as [number, number],
      })),
      startsAt: this.startsAt,
      gridLocksAt: this.gridLocksAt,
      deadlineAt: this.deadlineAt,
      resultsUntil: this.resultsUntil,
      subscribedPlayerIds: [...this.subscribed],
      standings: this.getSessionStandings(route.id),
    };
  }

  getReadyGridPlacements(): Array<RaceGridPlacement & { playerId: string }> {
    const grid = createRaceGrid(this.gates, this.maxParticipants);
    return this.current
      .filter((participant) => participant.status === 'ready')
      .map((participant) => ({
        ...grid[participant.gridPosition - 1]!,
        playerId: participant.playerId,
      }));
  }

  join(player: PublicPlayer, now: number): RaceJoinResult {
    if (this.subscribed.has(player.playerId)) {
      this.onPlayerAvailable(player, now);
      return 'already';
    }
    if (this.subscribed.size >= this.maxParticipants) return 'full';
    this.subscribed.add(player.playerId);
    this.enroll(player, now);
    this.touch();
    return 'joined';
  }

  onPlayerAvailable(player: PublicPlayer, now: number): boolean {
    if (!this.subscribed.has(player.playerId)) return false;
    const participant = this.findParticipant(player.playerId);
    if (participant) {
      if (participant.nickname === player.nickname) return false;
      participant.nickname = player.nickname;
      this.touch();
      return true;
    }
    this.enroll(player, now);
    this.touch();
    return true;
  }

  leave(playerId: string, now: number): boolean {
    if (!this.subscribed.delete(playerId)) return false;

    const queuedIndex = this.queued.findIndex((entry) => entry.playerId === playerId);
    if (queuedIndex >= 0) {
      this.queued.splice(queuedIndex, 1);
      this.reorder(this.queued);
    }

    const currentIndex = this.current.findIndex((entry) => entry.playerId === playerId);
    if (currentIndex >= 0) {
      if (this.status === 'countdown' || this.status === 'open') {
        this.current.splice(currentIndex, 1);
        this.reorder(this.current);
        if (this.current.length === 0) this.resetToOpen();
      } else if (this.status === 'running') {
        this.current[currentIndex]!.status = 'dnf';
        this.offCorridorSince.delete(playerId);
        this.finishIfComplete(now);
      }
    }
    this.touch();
    return true;
  }

  removePlayer(playerId: string, now: number): void {
    this.leave(playerId, now);
  }

  onPlayerMovement(player: PublicPlayer, now: number): boolean {
    if (this.status !== 'running' || this.startsAt === null) return false;
    const participant = this.current.find((entry) => entry.playerId === player.playerId);
    if (!participant || participant.status !== 'racing') return false;

    const coordinate: [number, number] = [player.longitude, player.latitude];
    if (
      distanceToRaceCorridorMeters(coordinate, this.gates) >
      this.corridorToleranceMeters
    ) {
      const outsideSince = this.offCorridorSince.get(player.playerId) ?? now;
      this.offCorridorSince.set(player.playerId, outsideSince);
      if (now - outsideSince >= OFF_CORRIDOR_GRACE_MS) {
        participant.status = 'dnf';
        this.offCorridorSince.delete(player.playerId);
        this.finishIfComplete(now);
        this.touch();
        return true;
      }
      return false;
    }
    this.offCorridorSince.delete(player.playerId);

    const nextGate = this.gates[participant.checkpoint];
    if (!nextGate || distanceMeters(coordinate, nextGate.center) > nextGate.radiusMeters) {
      return false;
    }

    participant.checkpoint += 1;
    if (participant.checkpoint >= this.gates.length) {
      participant.status = 'finished';
      participant.finishTimeMs = Math.max(0, now - this.startsAt);
      const routeBests = this.sessionBests.get(this.activeRoute.id) ?? new Map();
      const previous = routeBests.get(player.playerId);
      if (!previous || participant.finishTimeMs < previous.timeMs) {
        routeBests.set(player.playerId, {
          nickname: participant.nickname,
          timeMs: participant.finishTimeMs,
        });
        this.sessionBests.set(this.activeRoute.id, routeBests);
      }
      this.finishIfComplete(now);
    }
    this.touch();
    return true;
  }

  advance(now: number, players: ReadonlyMap<string, PublicPlayer>): boolean {
    const previousRevision = this.revision;
    if (
      this.status === 'countdown' &&
      !this.gridFinalized &&
      this.gridLocksAt !== null &&
      now >= this.gridLocksAt
    ) {
      this.shuffleCurrent();
      this.gridFinalized = true;
      if (this.startsAt !== null && now >= this.startsAt) {
        this.startsAt = now + STALLED_GRID_GRACE_MS;
      }
      this.touch();
    }

    if (this.status === 'countdown' && this.startsAt !== null && now >= this.startsAt) {
      this.current = this.current.filter((participant) => players.has(participant.playerId));
      if (this.current.length === 0) {
        const hasActiveSubscriber = [...this.subscribed].some((playerId) =>
          players.has(playerId),
        );
        if (hasActiveSubscriber) this.startSubscribedRaceOrOpen(now, players);
        else this.resetToOpen();
        this.touch();
        return this.revision !== previousRevision;
      }
      this.status = 'running';
      this.gridLocksAt = null;
      this.deadlineAt = this.startsAt + this.timing.timeLimitMs;
      for (const participant of this.current) {
        const player = players.get(participant.playerId);
        if (
          player &&
          distanceMeters([player.longitude, player.latitude], this.gates[0]!.center) <=
            this.gates[0]!.radiusMeters
        ) {
          participant.status = 'racing';
          participant.checkpoint = 1;
        } else {
          participant.status = 'dnf';
        }
      }
      this.touch();
      this.finishIfComplete(now);
    }

    if (this.status === 'running' && this.deadlineAt !== null && now >= this.deadlineAt) {
      for (const participant of this.current) {
        if (participant.status === 'racing') participant.status = 'dnf';
      }
      this.transitionToResults(now);
      this.touch();
    }

    if (this.status === 'results' && this.resultsUntil !== null && now >= this.resultsUntil) {
      this.rotateRoute();
      this.startSubscribedRaceOrOpen(now, players);
      this.touch();
    }
    return this.revision !== previousRevision;
  }

  private get activeRoute(): RaceRouteDefinition {
    return this.routes[this.routeIndex]!;
  }

  private get nextRoute(): RaceRouteDefinition {
    return this.routes[(this.routeIndex + 1) % this.routes.length]!;
  }

  private findParticipant(playerId: string): RaceParticipant | undefined {
    return [...this.current, ...this.queued].find((entry) => entry.playerId === playerId);
  }

  private enroll(player: PublicPlayer, now: number): void {
    const participant: RaceParticipant = {
      playerId: player.playerId,
      nickname: player.nickname,
      gridPosition: 1,
      checkpoint: 0,
      status: 'ready',
    };
    const canEnterCountdown =
      this.status === 'countdown' &&
      this.gridLocksAt !== null &&
      now < this.gridLocksAt &&
      this.current.length < this.maxParticipants;

    if (this.status === 'open' || canEnterCountdown) {
      participant.gridPosition = this.current.length + 1;
      this.current.push(participant);
      if (this.status === 'open') this.beginCountdown(now);
      return;
    }

    participant.gridPosition = this.queued.length + 1;
    participant.status = 'queued';
    this.queued.push(participant);
  }

  private beginCountdown(now: number): void {
    this.status = 'countdown';
    this.raceId = this.idFactory();
    this.roundNumber += 1;
    this.startsAt = now + this.timing.countdownMs;
    this.gridLocksAt = Math.max(now, this.startsAt - this.gridLockLeadMs);
    this.deadlineAt = null;
    this.resultsUntil = null;
    this.gridFinalized = false;
    this.offCorridorSince.clear();
  }

  private finishIfComplete(now: number): void {
    if (
      this.status === 'running' &&
      this.current.length > 0 &&
      this.current.every(
        (participant) => participant.status === 'finished' || participant.status === 'dnf',
      )
    ) {
      this.transitionToResults(now);
    }
  }

  private transitionToResults(now: number): void {
    this.status = 'results';
    this.resultsUntil = now + this.timing.resultsMs;
    this.deadlineAt = null;
    this.gridLocksAt = null;
    this.offCorridorSince.clear();
  }

  private rotateRoute(): void {
    this.routeIndex = (this.routeIndex + 1) % this.routes.length;
  }

  private startSubscribedRaceOrOpen(
    now: number,
    players: ReadonlyMap<string, PublicPlayer>,
  ): void {
    this.current = [...this.subscribed]
      .map((playerId) => players.get(playerId))
      .filter((player): player is PublicPlayer => player !== undefined)
      .slice(0, this.maxParticipants)
      .map((player, index) => ({
        playerId: player.playerId,
        nickname: player.nickname,
        gridPosition: index + 1,
        checkpoint: 0,
        status: 'ready' as const,
      }));
    this.queued = [];
    if (this.current.length > 0) this.beginCountdown(now);
    else this.resetToOpen();
  }

  private resetToOpen(): void {
    this.status = 'open';
    this.raceId = null;
    this.current = [];
    this.queued = [];
    this.startsAt = null;
    this.gridLocksAt = null;
    this.deadlineAt = null;
    this.resultsUntil = null;
    this.gridFinalized = false;
    this.offCorridorSince.clear();
  }

  private getSessionStandings(routeId: RaceRouteId): RaceStanding[] {
    return [...(this.sessionBests.get(routeId) ?? new Map()).entries()]
      .sort((left, right) => left[1].timeMs - right[1].timeMs)
      .map(([playerId, best], index) => ({
      playerId,
      nickname: best.nickname,
      timeMs: best.timeMs,
      position: index + 1,
    }));
  }

  private shuffleCurrent(): void {
    for (let index = this.current.length - 1; index > 0; index -= 1) {
      const value = Math.min(Math.max(this.random(), 0), 0.999_999_999);
      const target = Math.floor(value * (index + 1));
      [this.current[index], this.current[target]] = [
        this.current[target]!,
        this.current[index]!,
      ];
    }
    this.reorder(this.current);
  }

  private reorder(participants: RaceParticipant[]): void {
    participants.forEach((participant, index) => {
      participant.gridPosition = index + 1;
    });
  }

  private touch(): void {
    this.revision += 1;
  }
}
