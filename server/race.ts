import { randomUUID } from 'node:crypto';
import type {
  PlayerSnapshot,
  RaceGate,
  RaceParticipant,
  RaceStanding,
  RaceState,
  RaceStatus,
} from '../shared/contracts.js';
import {
  distanceMeters,
  moveCoordinate,
  normalizeHeading,
  toRadians,
} from '../shared/geo.js';
import { RACE_CONFIG, RACE_GATES } from '../shared/world.js';

export interface RaceTiming {
  countdownMs: number;
  timeLimitMs: number;
  resultsMs: number;
}

export interface RaceManagerOptions {
  gates?: readonly RaceGate[];
  timing?: Partial<RaceTiming>;
  maxParticipants?: number;
  corridorToleranceMeters?: number;
  idFactory?: () => string;
}

export type RaceJoinResult = 'joined' | 'already' | 'full' | 'too-far';

type PublicPlayer = Pick<
  PlayerSnapshot,
  'playerId' | 'nickname' | 'longitude' | 'latitude'
>;

interface SessionBest {
  nickname: string;
  timeMs: number;
}

export interface RaceGridPlacement {
  gridPosition: number;
  longitude: number;
  latitude: number;
  heading: number;
}

const OFF_CORRIDOR_GRACE_MS = 3_000;

function cloneParticipant(participant: RaceParticipant): RaceParticipant {
  return { ...participant };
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
  readonly gates: RaceGate[];
  readonly timing: RaceTiming;
  readonly maxParticipants: number;
  readonly corridorToleranceMeters: number;

  private status: RaceStatus = 'open';
  private raceId: string | null = null;
  private current: RaceParticipant[] = [];
  private queued: RaceParticipant[] = [];
  private startsAt: number | null = null;
  private deadlineAt: number | null = null;
  private resultsUntil: number | null = null;
  private readonly offCorridorSince = new Map<string, number>();
  private readonly sessionBest = new Map<string, SessionBest>();
  private readonly idFactory: () => string;
  private revision = 0;

  constructor(options: RaceManagerOptions = {}) {
    this.gates = (options.gates ?? RACE_GATES).map((gate) => ({
      ...gate,
      center: [...gate.center] as [number, number],
    }));
    if (this.gates.length < 2) throw new Error('A race requires at least two gates');
    this.timing = {
      countdownMs: options.timing?.countdownMs ?? RACE_CONFIG.countdownMs,
      timeLimitMs: options.timing?.timeLimitMs ?? RACE_CONFIG.timeLimitMs,
      resultsMs: options.timing?.resultsMs ?? RACE_CONFIG.resultsMs,
    };
    this.maxParticipants = options.maxParticipants ?? RACE_CONFIG.maxParticipants;
    this.corridorToleranceMeters =
      options.corridorToleranceMeters ?? RACE_CONFIG.corridorToleranceMeters;
    this.idFactory = options.idFactory ?? randomUUID;
  }

  get version(): number {
    return this.revision;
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
    return {
      modeId: RACE_CONFIG.modeId,
      raceId: this.raceId,
      status: this.status,
      participants: [...this.current, ...this.queued].map(cloneParticipant),
      gates: this.gates.map((gate) => ({
        ...gate,
        center: [...gate.center] as [number, number],
      })),
      startsAt: this.startsAt,
      deadlineAt: this.deadlineAt,
      resultsUntil: this.resultsUntil,
      standings: this.getSessionStandings(),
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
    if (this.findParticipant(player.playerId)) return 'already';
    if (
      distanceMeters(
        [player.longitude, player.latitude],
        this.gates[0]!.center,
      ) > RACE_CONFIG.joinRadiusMeters
    ) {
      return 'too-far';
    }

    if (this.status === 'running' || this.status === 'results') {
      if (this.queued.length >= this.maxParticipants) return 'full';
      this.queued.push({
        playerId: player.playerId,
        nickname: player.nickname,
        gridPosition: this.queued.length + 1,
        checkpoint: 0,
        status: 'queued',
      });
      this.touch();
      return 'joined';
    }

    if (this.current.length >= this.maxParticipants) return 'full';
    this.current.push({
      playerId: player.playerId,
      nickname: player.nickname,
      gridPosition: this.current.length + 1,
      checkpoint: 0,
      status: 'ready',
    });
    if (this.status === 'open') this.beginCountdown(now);
    this.touch();
    return 'joined';
  }

  leave(playerId: string, now: number): boolean {
    const queuedIndex = this.queued.findIndex((entry) => entry.playerId === playerId);
    if (queuedIndex >= 0) {
      this.queued.splice(queuedIndex, 1);
      this.reorder(this.queued);
      this.touch();
      return true;
    }

    const currentIndex = this.current.findIndex((entry) => entry.playerId === playerId);
    if (currentIndex < 0) return false;
    if (this.status === 'countdown' || this.status === 'open') {
      this.current.splice(currentIndex, 1);
      this.reorder(this.current);
      if (this.current.length === 0) this.resetToOpen();
    } else if (this.status === 'running') {
      this.current[currentIndex]!.status = 'dnf';
      this.offCorridorSince.delete(playerId);
      this.finishIfComplete(now);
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
      const finishTimeMs = Math.max(0, now - this.startsAt);
      participant.status = 'finished';
      participant.finishTimeMs = finishTimeMs;
      const previous = this.sessionBest.get(player.playerId);
      if (!previous || finishTimeMs < previous.timeMs) {
        this.sessionBest.set(player.playerId, {
          nickname: participant.nickname,
          timeMs: finishTimeMs,
        });
      }
      this.finishIfComplete(now);
    }
    this.touch();
    return true;
  }

  advance(now: number, players: ReadonlyMap<string, PublicPlayer>): boolean {
    const previousRevision = this.revision;
    if (this.status === 'countdown' && this.startsAt !== null && now >= this.startsAt) {
      this.status = 'running';
      this.deadlineAt = this.startsAt + this.timing.timeLimitMs;
      for (const participant of this.current) {
        const player = players.get(participant.playerId);
        if (
          player &&
          distanceMeters(
            [player.longitude, player.latitude],
            this.gates[0]!.center,
          ) <= this.gates[0]!.radiusMeters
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
      this.startQueuedRaceOrOpen(now);
      this.touch();
    }
    return this.revision !== previousRevision;
  }

  private findParticipant(playerId: string): RaceParticipant | undefined {
    return [...this.current, ...this.queued].find((entry) => entry.playerId === playerId);
  }

  private beginCountdown(now: number): void {
    this.status = 'countdown';
    this.raceId = this.idFactory();
    this.startsAt = now + this.timing.countdownMs;
    this.deadlineAt = null;
    this.resultsUntil = null;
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
    this.offCorridorSince.clear();
  }

  private startQueuedRaceOrOpen(now: number): void {
    this.current = this.queued.map((participant, index) => ({
      ...participant,
      gridPosition: index + 1,
      checkpoint: 0,
      status: 'ready',
      finishTimeMs: undefined,
    }));
    this.queued = [];
    if (this.current.length > 0) {
      this.beginCountdown(now);
    } else {
      this.resetToOpen();
    }
  }

  private resetToOpen(): void {
    this.status = 'open';
    this.raceId = null;
    this.current = [];
    this.startsAt = null;
    this.deadlineAt = null;
    this.resultsUntil = null;
    this.offCorridorSince.clear();
  }

  private getSessionStandings(): RaceStanding[] {
    return [...this.sessionBest.entries()]
      .sort((left, right) => left[1].timeMs - right[1].timeMs)
      .map(([playerId, best], index) => ({
        playerId,
        nickname: best.nickname,
        timeMs: best.timeMs,
        position: index + 1,
      }));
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
