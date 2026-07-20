import { randomUUID } from 'node:crypto';
import type {
  FreeRoamAuraTier,
  FreeRoamAward,
  FreeRoamDelta,
  FreeRoamPickup,
  FreeRoamSelf,
  FreeRoamStanding,
  FreeRoamState,
  PlayerActorType,
} from '../shared/contracts.js';
import { distanceMeters, isWithinWorld, moveCoordinate } from '../shared/geo.js';

export const FREE_ROAM_MIN_PICKUPS = 24;
export const FREE_ROAM_MAX_PICKUPS = 96;
export const FREE_ROAM_REFILL_INTERVAL_MS = 1_000;
export const FREE_ROAM_DELTA_INTERVAL_MS = 200;
export const FREE_ROAM_PICKUP_TTL_MS = 60_000;
export const FREE_ROAM_STREAK_WINDOW_MS = 8_000;
export const FREE_ROAM_CAPTURE_RADIUS_METERS = 8;
export const FREE_ROAM_MIN_SPAWN_DISTANCE_METERS = 70;
export const FREE_ROAM_MAX_SPAWN_DISTANCE_METERS = 280;
export const FREE_ROAM_RETENTION_RADIUS_METERS = 360;
export const FREE_ROAM_PICKUP_SEPARATION_METERS = 20;
export const FREE_ROAM_HUMAN_CLEARANCE_METERS = 18;

const MAX_SPAWN_ATTEMPTS_PER_PICKUP = 96;
const GOLDEN_ANGLE_DEGREES = 137.507_764;

type Coordinate = [number, number];

export interface FreeRoamHuman {
  playerId: string;
  actorType: PlayerActorType;
  nickname: string;
  longitude: number;
  latitude: number;
  subscribedToPlaylist: boolean;
}

export interface FreeRoamManagerOptions {
  enabled: boolean;
  now?: () => number;
  random?: () => number;
  pickupIdFactory?: () => string;
  refillIntervalMs?: number;
  pickupTtlMs?: number;
  streakWindowMs?: number;
  captureRadiusMeters?: number;
  minSpawnDistanceMeters?: number;
  maxSpawnDistanceMeters?: number;
  pickupSeparationMeters?: number;
  humanClearanceMeters?: number;
  maxSpawnAttemptsPerPickup?: number;
}

export interface FreeRoamTickResult {
  delta: FreeRoamDelta;
  spawnedPickupCount: number;
  expiredPickupCount: number;
}

export interface FreeRoamCaptureResult {
  delta: FreeRoamDelta;
  award: FreeRoamAward;
}

interface PlayerProgress {
  playerId: string;
  nickname: string;
  currentStreak: number;
  bestStreak: number;
  auraTier: FreeRoamAuraTier;
  streakExpiresAt: number | null;
  bestAchievedAt: number;
  joinedOrder: number;
}

export function freeRoamTargetPickupCount(eligibleHumanCount: number): number {
  const count = Number.isFinite(eligibleHumanCount)
    ? Math.max(0, Math.floor(eligibleHumanCount))
    : 0;
  if (count === 0) return 0;
  return Math.min(
    FREE_ROAM_MAX_PICKUPS,
    Math.max(FREE_ROAM_MIN_PICKUPS, 16 + 8 * count),
  );
}

export function freeRoamAuraTier(streak: number): FreeRoamAuraTier {
  if (streak >= 25) return 25;
  if (streak >= 10) return 10;
  if (streak >= 5) return 5;
  return 0;
}

export function freeRoamMinimumCoveragePerHuman(
  targetPickupCount: number,
  eligibleHumanCount: number,
): number {
  const humans = Math.max(0, Math.floor(eligibleHumanCount));
  if (humans === 0) return 0;
  return Math.floor(Math.max(0, Math.floor(targetPickupCount)) / humans);
}

export function distanceToFreeRoamSegmentMeters(
  point: Coordinate,
  start: Coordinate,
  end: Coordinate,
): number {
  return projectOntoFreeRoamSegment(point, start, end).distanceMeters;
}

function projectOntoFreeRoamSegment(
  point: Coordinate,
  start: Coordinate,
  end: Coordinate,
): { distanceMeters: number; fraction: number } {
  const referenceLatitude = ((point[1] + start[1] + end[1]) / 3) * (Math.PI / 180);
  const longitudeScale = Math.max(0.01, Math.cos(referenceLatitude)) * 111_320;
  const latitudeScale = 110_574;
  const segmentX = (end[0] - start[0]) * longitudeScale;
  const segmentY = (end[1] - start[1]) * latitudeScale;
  const pointX = (point[0] - start[0]) * longitudeScale;
  const pointY = (point[1] - start[1]) * latitudeScale;
  const squaredLength = segmentX * segmentX + segmentY * segmentY;
  const fraction =
    squaredLength === 0
      ? 0
      : Math.max(0, Math.min(1, (pointX * segmentX + pointY * segmentY) / squaredLength));
  const projected: Coordinate = [
    start[0] + (end[0] - start[0]) * fraction,
    start[1] + (end[1] - start[1]) * fraction,
  ];
  return { distanceMeters: distanceMeters(point, projected), fraction };
}

export class FreeRoamManager {
  readonly enabled: boolean;
  readonly streakWindowMs: number;

  private readonly now: () => number;
  private readonly random: () => number;
  private readonly pickupIdFactory: () => string;
  private readonly refillIntervalMs: number;
  private readonly pickupTtlMs: number;
  private readonly captureRadiusMeters: number;
  private readonly minSpawnDistanceMeters: number;
  private readonly maxSpawnDistanceMeters: number;
  private readonly pickupSeparationMeters: number;
  private readonly humanClearanceMeters: number;
  private readonly maxSpawnAttemptsPerPickup: number;
  private readonly pickups = new Map<string, FreeRoamPickup>();
  private readonly progressByPlayerId = new Map<string, PlayerProgress>();
  private currentRevision = 0;
  private lastRefillAt: number | null = null;
  private playerOrder = 0;
  private pickupSequence = 0;

  constructor(options: FreeRoamManagerOptions) {
    this.enabled = options.enabled;
    this.now = options.now ?? Date.now;
    this.random = options.random ?? Math.random;
    this.pickupIdFactory = options.pickupIdFactory ?? randomUUID;
    this.refillIntervalMs = positiveOrZero(
      options.refillIntervalMs,
      FREE_ROAM_REFILL_INTERVAL_MS,
    );
    this.pickupTtlMs = positive(options.pickupTtlMs, FREE_ROAM_PICKUP_TTL_MS);
    this.streakWindowMs = positive(options.streakWindowMs, FREE_ROAM_STREAK_WINDOW_MS);
    this.captureRadiusMeters = positive(
      options.captureRadiusMeters,
      FREE_ROAM_CAPTURE_RADIUS_METERS,
    );
    this.minSpawnDistanceMeters = positiveOrZero(
      options.minSpawnDistanceMeters,
      FREE_ROAM_MIN_SPAWN_DISTANCE_METERS,
    );
    this.maxSpawnDistanceMeters = Math.max(
      this.minSpawnDistanceMeters,
      positive(options.maxSpawnDistanceMeters, FREE_ROAM_MAX_SPAWN_DISTANCE_METERS),
    );
    this.pickupSeparationMeters = positiveOrZero(
      options.pickupSeparationMeters,
      FREE_ROAM_PICKUP_SEPARATION_METERS,
    );
    this.humanClearanceMeters = positiveOrZero(
      options.humanClearanceMeters,
      FREE_ROAM_HUMAN_CLEARANCE_METERS,
    );
    this.maxSpawnAttemptsPerPickup = Math.max(
      1,
      Math.floor(options.maxSpawnAttemptsPerPickup ?? MAX_SPAWN_ATTEMPTS_PER_PICKUP),
    );
  }

  get revision(): number {
    return this.currentRevision;
  }

  get pickupCount(): number {
    return this.pickups.size;
  }

  get playerCount(): number {
    return this.progressByPlayerId.size;
  }

  getPlayerBestStreak(playerId: string): number | null {
    return this.progressByPlayerId.get(playerId)?.bestStreak ?? null;
  }

  registerPlayer(playerId: string, nickname: string, now = this.now()): FreeRoamDelta | null {
    if (!this.enabled) return null;
    const existing = this.progressByPlayerId.get(playerId);
    if (existing) {
      if (existing.nickname === nickname) return null;
      existing.nickname = nickname;
      return this.createDelta(now);
    }
    this.progressByPlayerId.set(playerId, {
      playerId,
      nickname,
      currentStreak: 0,
      bestStreak: 0,
      auraTier: 0,
      streakExpiresAt: null,
      bestAchievedAt: now,
      joinedOrder: this.playerOrder++,
    });
    return this.createDelta(now);
  }

  removePlayer(playerId: string, now = this.now()): FreeRoamDelta | null {
    if (!this.enabled || !this.progressByPlayerId.delete(playerId)) return null;
    return this.createDelta(now);
  }

  closeStreak(playerId: string, now = this.now()): FreeRoamDelta | null {
    if (!this.enabled) return null;
    const progress = this.progressByPlayerId.get(playerId);
    if (!progress || progress.currentStreak === 0) return null;
    progress.currentStreak = 0;
    progress.auraTier = 0;
    progress.streakExpiresAt = null;
    return this.createDelta(now);
  }

  tick(humans: readonly FreeRoamHuman[], now = this.now()): FreeRoamTickResult | null {
    if (!this.enabled) return null;
    const removedPickupIds: string[] = [];
    const standingsChanged = this.closeExpiredStreaks(now);
    let expiredPickupCount = 0;
    const realHumans = humans.filter((human) => human.actorType === 'human');
    const eligibleHumans = realHumans.filter((human) => !human.subscribedToPlaylist);
    for (const pickup of [...this.pickups.values()]) {
      if (pickup.expiresAt > now) continue;
      this.pickups.delete(pickup.pickupId);
      removedPickupIds.push(pickup.pickupId);
      expiredPickupCount += 1;
    }
    if (eligibleHumans.length > 0) {
      for (const pickup of [...this.pickups.values()]) {
        const retained = eligibleHumans.some(
          (human) =>
            distanceMeters(
              [pickup.longitude, pickup.latitude],
              [human.longitude, human.latitude],
            ) <= FREE_ROAM_RETENTION_RADIUS_METERS,
        );
        if (retained) continue;
        this.pickups.delete(pickup.pickupId);
        removedPickupIds.push(pickup.pickupId);
      }
    }
    const target = freeRoamTargetPickupCount(eligibleHumans.length);
    if (this.pickups.size > target) {
      const excess = this.pickups.size - target;
      for (const pickup of [...this.pickups.values()].slice(0, excess)) {
        this.pickups.delete(pickup.pickupId);
        removedPickupIds.push(pickup.pickupId);
      }
    }

    const upsertedPickups: FreeRoamPickup[] = [];
    const refillDue =
      this.lastRefillAt === null || now - this.lastRefillAt >= this.refillIntervalMs;
    if (refillDue) {
      this.lastRefillAt = now;
      this.rebalanceCoverage(eligibleHumans, target, removedPickupIds);
      const missing = Math.max(0, target - this.pickups.size);
      for (let index = 0; index < missing; index += 1) {
        const pickup = this.spawnPickup(eligibleHumans, realHumans, now, index);
        if (!pickup) break;
        this.pickups.set(pickup.pickupId, pickup);
        upsertedPickups.push(pickup);
      }
    }

    if (removedPickupIds.length === 0 && upsertedPickups.length === 0 && !standingsChanged) {
      return null;
    }
    return {
      delta: this.createDelta(now, upsertedPickups, removedPickupIds),
      spawnedPickupCount: upsertedPickups.length,
      expiredPickupCount,
    };
  }

  captureFirst(
    playerId: string,
    previousCoordinate: Coordinate,
    nextCoordinate: Coordinate,
    eligible: boolean,
    now = this.now(),
  ): FreeRoamCaptureResult | null {
    if (!this.enabled || !eligible) return null;
    const progress = this.progressByPlayerId.get(playerId);
    if (!progress) return null;
    let captured: FreeRoamPickup | undefined;
    let capturedFraction = Number.POSITIVE_INFINITY;
    for (const pickup of this.pickups.values()) {
      if (pickup.expiresAt <= now) continue;
      const projection = projectOntoFreeRoamSegment(
        [pickup.longitude, pickup.latitude],
        previousCoordinate,
        nextCoordinate,
      );
      if (
        projection.distanceMeters <= this.captureRadiusMeters &&
        projection.fraction < capturedFraction
      ) {
        captured = pickup;
        capturedFraction = projection.fraction;
      }
    }
    if (!captured) return null;
    this.pickups.delete(captured.pickupId);

    if (progress.streakExpiresAt === null || now >= progress.streakExpiresAt) {
      progress.currentStreak = 0;
      progress.auraTier = 0;
    }
    const previousAuraTier = progress.auraTier;
    progress.currentStreak += captured.value;
    progress.auraTier = freeRoamAuraTier(progress.currentStreak);
    progress.streakExpiresAt = now + this.streakWindowMs;
    if (progress.currentStreak > progress.bestStreak) {
      progress.bestStreak = progress.currentStreak;
      progress.bestAchievedAt = now;
    }
    const milestone =
      progress.auraTier > previousAuraTier && progress.auraTier !== 0
        ? progress.auraTier
        : null;
    const delta = this.createDelta(now, [], [captured.pickupId]);
    return {
      delta,
      award: {
        pickupId: captured.pickupId,
        kind: captured.kind,
        value: captured.value,
        currentStreak: progress.currentStreak,
        bestStreak: progress.bestStreak,
        auraTier: progress.auraTier,
        milestone,
        serverTime: now,
        expiresAt: progress.streakExpiresAt,
      },
    };
  }

  getState(selfId: string | null, serverTime = this.now()): FreeRoamState {
    if (!this.enabled) {
      return {
        enabled: false,
        revision: 0,
        serverTime,
        streakWindowMs: this.streakWindowMs,
        pickups: [],
        standings: [],
        self: null,
      };
    }
    const standings = this.getStandings();
    const selfStanding = selfId
      ? standings.find((standing) => standing.playerId === selfId)
      : undefined;
    const progress = selfId ? this.progressByPlayerId.get(selfId) : undefined;
    const self: FreeRoamSelf | null =
      selfStanding && progress
        ? { ...selfStanding, expiresAt: progress.streakExpiresAt }
        : null;
    return {
      enabled: true,
      revision: this.currentRevision,
      serverTime,
      streakWindowMs: this.streakWindowMs,
      pickups: [...this.pickups.values()].map(clonePickup),
      standings,
      self,
    };
  }

  private closeExpiredStreaks(now: number): boolean {
    let changed = false;
    for (const progress of this.progressByPlayerId.values()) {
      if (
        progress.currentStreak === 0 ||
        progress.streakExpiresAt === null ||
        progress.streakExpiresAt > now
      ) {
        continue;
      }
      progress.currentStreak = 0;
      progress.auraTier = 0;
      progress.streakExpiresAt = null;
      changed = true;
    }
    return changed;
  }

  private spawnPickup(
    eligibleHumans: readonly FreeRoamHuman[],
    realHumans: readonly FreeRoamHuman[],
    now: number,
    spawnIndex: number,
  ): FreeRoamPickup | null {
    if (eligibleHumans.length === 0) return null;
    const human = this.leastCoveredHuman(eligibleHumans);
    for (let attempt = 0; attempt < this.maxSpawnAttemptsPerPickup; attempt += 1) {
      const distanceRange = this.maxSpawnDistanceMeters - this.minSpawnDistanceMeters;
      const distance =
        this.minSpawnDistanceMeters +
        ((unitRandom(this.random) + attempt * 0.381_966) % 1) * distanceRange;
      const heading =
        (unitRandom(this.random) * 360 + (attempt + spawnIndex) * GOLDEN_ANGLE_DEGREES) %
        360;
      const coordinate = moveCoordinate(
        [human.longitude, human.latitude],
        heading,
        distance,
      );
      if (!isWithinWorld(coordinate[0], coordinate[1])) continue;
      if (
        realHumans.some(
          (candidate) =>
            distanceMeters(coordinate, [candidate.longitude, candidate.latitude]) <
            this.humanClearanceMeters,
        )
      ) {
        continue;
      }
      if (
        [...this.pickups.values()].some(
          (pickup) =>
            distanceMeters(coordinate, [pickup.longitude, pickup.latitude]) <
            this.pickupSeparationMeters,
        )
      ) {
        continue;
      }
      const rare = unitRandom(this.random) >= 0.9;
      return {
        pickupId: this.allocatePickupId(),
        kind: rare ? 'rare' : 'common',
        value: rare ? 3 : 1,
        longitude: coordinate[0],
        latitude: coordinate[1],
        expiresAt: now + this.pickupTtlMs,
      };
    }
    return null;
  }

  private rebalanceCoverage(
    eligibleHumans: readonly FreeRoamHuman[],
    targetPickupCount: number,
    removedPickupIds: string[],
  ): void {
    const minimumCoverage = freeRoamMinimumCoveragePerHuman(
      targetPickupCount,
      eligibleHumans.length,
    );
    if (minimumCoverage === 0 || eligibleHumans.length === 0) return;

    const coverageByPlayerId = new Map(
      eligibleHumans.map((human) => [human.playerId, 0]),
    );
    const coveredPlayersByPickupId = new Map<string, string[]>();
    for (const pickup of this.pickups.values()) {
      const coveredPlayerIds = eligibleHumans
        .filter(
          (human) =>
            distanceMeters(
              [pickup.longitude, pickup.latitude],
              [human.longitude, human.latitude],
            ) <= FREE_ROAM_RETENTION_RADIUS_METERS,
        )
        .map((human) => human.playerId);
      coveredPlayersByPickupId.set(pickup.pickupId, coveredPlayerIds);
      for (const playerId of coveredPlayerIds) {
        coverageByPlayerId.set(playerId, (coverageByPlayerId.get(playerId) ?? 0) + 1);
      }
    }

    const totalDeficit = (): number =>
      eligibleHumans.reduce(
        (sum, human) =>
          sum + Math.max(0, minimumCoverage - (coverageByPlayerId.get(human.playerId) ?? 0)),
        0,
      );
    let transfersNeeded = Math.max(
      0,
      totalDeficit() - Math.max(0, targetPickupCount - this.pickups.size),
    );
    while (transfersNeeded > 0) {
      let donorPickupId: string | null = null;
      let donorSurplus = Number.NEGATIVE_INFINITY;
      for (const pickup of this.pickups.values()) {
        const coveredPlayerIds = coveredPlayersByPickupId.get(pickup.pickupId) ?? [];
        if (coveredPlayerIds.length === 0) continue;
        const canRemove = coveredPlayerIds.every(
          (playerId) => (coverageByPlayerId.get(playerId) ?? 0) > minimumCoverage,
        );
        if (!canRemove) continue;
        const surplus = Math.min(
          ...coveredPlayerIds.map(
            (playerId) => (coverageByPlayerId.get(playerId) ?? 0) - minimumCoverage,
          ),
        );
        if (surplus > donorSurplus) {
          donorPickupId = pickup.pickupId;
          donorSurplus = surplus;
        }
      }
      if (!donorPickupId) break;
      this.pickups.delete(donorPickupId);
      removedPickupIds.push(donorPickupId);
      for (const playerId of coveredPlayersByPickupId.get(donorPickupId) ?? []) {
        coverageByPlayerId.set(playerId, (coverageByPlayerId.get(playerId) ?? 1) - 1);
      }
      coveredPlayersByPickupId.delete(donorPickupId);
      transfersNeeded -= 1;
    }
  }

  private leastCoveredHuman(
    eligibleHumans: readonly FreeRoamHuman[],
  ): FreeRoamHuman {
    let minimumCoverage = Number.POSITIVE_INFINITY;
    let candidates: FreeRoamHuman[] = [];
    for (const human of eligibleHumans) {
      let coverage = 0;
      for (const pickup of this.pickups.values()) {
        if (
          distanceMeters(
            [pickup.longitude, pickup.latitude],
            [human.longitude, human.latitude],
          ) <= FREE_ROAM_RETENTION_RADIUS_METERS
        ) {
          coverage += 1;
        }
      }
      if (coverage < minimumCoverage) {
        minimumCoverage = coverage;
        candidates = [human];
      } else if (coverage === minimumCoverage) {
        candidates.push(human);
      }
    }
    if (candidates.length === 1) return candidates[0]!;
    return candidates[Math.floor(unitRandom(this.random) * candidates.length)]!;
  }

  private allocatePickupId(): string {
    const candidate = this.pickupIdFactory();
    if (candidate && !this.pickups.has(candidate)) return candidate;
    let fallback: string;
    do {
      fallback = `${candidate || 'pickup'}-${++this.pickupSequence}`;
    } while (this.pickups.has(fallback));
    return fallback;
  }

  private createDelta(
    serverTime: number,
    upsertedPickups: readonly FreeRoamPickup[] = [],
    removedPickupIds: readonly string[] = [],
  ): FreeRoamDelta {
    this.currentRevision += 1;
    return {
      revision: this.currentRevision,
      serverTime,
      upsertedPickups: upsertedPickups.map(clonePickup),
      removedPickupIds: [...removedPickupIds],
      standings: this.getStandings(),
    };
  }

  private getStandings(): FreeRoamStanding[] {
    return [...this.progressByPlayerId.values()]
      .sort((left, right) => {
        const scoreDifference = right.bestStreak - left.bestStreak;
        if (scoreDifference !== 0) return scoreDifference;
        const achievedDifference = left.bestAchievedAt - right.bestAchievedAt;
        if (achievedDifference !== 0) return achievedDifference;
        const orderDifference = left.joinedOrder - right.joinedOrder;
        if (orderDifference !== 0) return orderDifference;
        return left.playerId.localeCompare(right.playerId);
      })
      .map((progress, index) => ({
        playerId: progress.playerId,
        nickname: progress.nickname,
        currentStreak: progress.currentStreak,
        bestStreak: progress.bestStreak,
        auraTier: progress.auraTier,
        position: index + 1,
      }));
  }
}

function unitRandom(random: () => number): number {
  const value = random();
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(0.999_999_999, value));
}

function positive(value: number | undefined, fallback: number): number {
  return Number.isFinite(value) && value !== undefined && value > 0 ? value : fallback;
}

function positiveOrZero(value: number | undefined, fallback: number): number {
  return Number.isFinite(value) && value !== undefined && value >= 0 ? value : fallback;
}

function clonePickup(pickup: FreeRoamPickup): FreeRoamPickup {
  return { ...pickup };
}
