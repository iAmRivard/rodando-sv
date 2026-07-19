import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { distanceMeters, normalizeHeading } from '../shared/geo.js';
import {
  RACE_ROUTE_IDS,
  type CarBody,
  type CarColor,
  type PlayerSnapshot,
  type RaceRouteId,
} from '../shared/contracts.js';

export const GUIDE_GLOBAL_LIMIT = 48;
export const GUIDE_ADJUSTMENT_INTERVAL_MS = 5_000;
export const GUIDE_MOVEMENT_INTERVAL_MS = 200;

type Coordinate = [number, number];

export interface GuideIdentity {
  playerId: `guide:${string}`;
  nickname: string;
  body: CarBody;
  color: CarColor;
  speedMps: number;
}

export const GUIDE_IDENTITIES: readonly GuideIdentity[] = [
  {
    playerId: 'guide:torogoz',
    nickname: 'Torogoz',
    body: 'torogoz',
    color: 'cielo',
    speedMps: 21,
  },
  {
    playerId: 'guide:izalco',
    nickname: 'Izalco',
    body: 'volcan-gt',
    color: 'magma',
    speedMps: 24,
  },
  {
    playerId: 'guide:maquilishuat',
    nickname: 'Maquilishuat',
    body: 'coyote-4x4',
    color: 'bosque',
    speedMps: 26,
  },
] as const;

export interface GuideRoute {
  id: RaceRouteId;
  name: string;
  coordinates: readonly Coordinate[];
}

export interface GuideHumanPosition {
  playerId: string;
  longitude: number;
  latitude: number;
}

export type GuideSnapshot = Omit<PlayerSnapshot, 'actorType'> & {
  actorType: 'guide';
};

export interface GuideLifecycleAddition {
  playerId: string;
  routeId: RaceRouteId;
}

export interface GuideLifecycleChange {
  added: GuideLifecycleAddition[];
  removed: string[];
}

export interface GuideManagerOptions {
  routes: readonly GuideRoute[];
  now?: () => number;
  adjustmentIntervalMs?: number;
  movementIntervalMs?: number;
}

interface PreparedRoute extends GuideRoute {
  coordinates: Coordinate[];
  cumulativeMeters: number[];
  totalLengthMeters: number;
}

interface ActiveGuide {
  identity: GuideIdentity;
  route: PreparedRoute;
  distanceAlongMeters: number;
  direction: 1 | -1;
  longitude: number;
  latitude: number;
  heading: number;
  lastMovementAt: number;
}

interface NearestRoutePoint {
  route: PreparedRoute;
  distanceAlongMeters: number;
  distanceToHumanMeters: number;
}

interface RouteGeoJson {
  type?: unknown;
  features?: unknown;
}

interface RouteFeatureGeoJson {
  type?: unknown;
  properties?: unknown;
  geometry?: unknown;
}

interface RoutePropertiesGeoJson {
  id?: unknown;
  name?: unknown;
}

interface RouteGeometryGeoJson {
  type?: unknown;
  coordinates?: unknown;
}

export function guideTargetForHumanCount(humanCount: number): number {
  if (humanCount <= 0 || humanCount >= 4) return 0;
  return 4 - Math.floor(humanCount);
}

export function remainingGuideCapacity(
  activeGuideCount: number,
  limit = GUIDE_GLOBAL_LIMIT,
): number {
  return Math.max(0, Math.floor(limit) - Math.max(0, Math.floor(activeGuideCount)));
}

export function createGuideRoute(
  id: RaceRouteId,
  name: string,
  coordinates: readonly Coordinate[],
): GuideRoute {
  validateCoordinates(id, coordinates);
  return {
    id,
    name: name.trim() || id,
    coordinates: coordinates.map(([longitude, latitude]) => [longitude, latitude]),
  };
}

export function loadGuideRouteCatalog(
  dataDirectory = resolve(process.cwd(), 'public', 'data'),
): GuideRoute[] {
  return RACE_ROUTE_IDS.map((routeId) => {
    const filePath = join(dataDirectory, `${routeId}.geojson`);
    let parsed: RouteGeoJson;
    try {
      parsed = JSON.parse(readFileSync(filePath, 'utf8')) as RouteGeoJson;
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(`Unable to load guide route ${routeId}: ${detail}`);
    }

    if (parsed.type !== 'FeatureCollection' || !Array.isArray(parsed.features)) {
      throw new Error(`Guide route ${routeId} must be a GeoJSON FeatureCollection`);
    }
    if (parsed.features.length !== 1) {
      throw new Error(`Guide route ${routeId} must contain exactly one feature`);
    }

    const feature = parsed.features[0] as RouteFeatureGeoJson;
    const properties = feature.properties as RoutePropertiesGeoJson | undefined;
    const geometry = feature.geometry as RouteGeometryGeoJson | undefined;
    if (
      feature.type !== 'Feature' ||
      properties?.id !== routeId ||
      geometry?.type !== 'LineString' ||
      !Array.isArray(geometry.coordinates)
    ) {
      throw new Error(`Guide route ${routeId} has inconsistent metadata or geometry`);
    }

    const coordinates = geometry.coordinates.map((value) => {
      if (
        !Array.isArray(value) ||
        value.length < 2 ||
        !Number.isFinite(value[0]) ||
        !Number.isFinite(value[1])
      ) {
        throw new Error(`Guide route ${routeId} contains an invalid coordinate`);
      }
      return [Number(value[0]), Number(value[1])] as Coordinate;
    });
    return createGuideRoute(
      routeId,
      typeof properties.name === 'string' ? properties.name : routeId,
      coordinates,
    );
  });
}

export class GuideManager {
  private readonly routes: PreparedRoute[];
  private readonly now: () => number;
  private readonly adjustmentIntervalMs: number;
  private readonly movementIntervalMs: number;
  private readonly guides = new Map<string, ActiveGuide>();
  private readonly greetedHumanIds = new Set<string>();
  private lastAdjustmentAt: number | null = null;

  constructor(options: GuideManagerOptions) {
    if (options.routes.length === 0) {
      throw new Error('GuideManager requires at least one route');
    }
    this.routes = options.routes.map(prepareRoute);
    this.now = options.now ?? Date.now;
    this.adjustmentIntervalMs = Math.max(
      0,
      options.adjustmentIntervalMs ?? GUIDE_ADJUSTMENT_INTERVAL_MS,
    );
    this.movementIntervalMs = Math.max(
      1,
      options.movementIntervalMs ?? GUIDE_MOVEMENT_INTERVAL_MS,
    );
  }

  get size(): number {
    return this.guides.size;
  }

  get guideIds(): readonly string[] {
    return [...this.guides.keys()];
  }

  reconcile(
    humans: readonly GuideHumanPosition[],
    availableGlobalSlots = GUIDE_GLOBAL_LIMIT,
    now = this.now(),
    targetLimit = GUIDE_IDENTITIES.length,
  ): GuideLifecycleChange {
    const change: GuideLifecycleChange = { added: [], removed: [] };
    const target = Math.min(
      guideTargetForHumanCount(humans.length),
      Math.max(0, Math.floor(targetLimit)),
    );
    if (target === this.guides.size) return change;

    const intervalElapsed =
      this.lastAdjustmentAt === null || now - this.lastAdjustmentAt >= this.adjustmentIntervalMs;
    if (!intervalElapsed) return change;

    if (target < this.guides.size) {
      const guideId = [...this.guides.keys()].at(-1);
      if (!guideId) return change;
      this.guides.delete(guideId);
      this.lastAdjustmentAt = now;
      change.removed.push(guideId);
      return change;
    }

    if (remainingGuideCapacity(0, availableGlobalSlots) === 0 || humans.length === 0) {
      return change;
    }

    const identity = GUIDE_IDENTITIES.find((candidate) => !this.guides.has(candidate.playerId));
    if (!identity) return change;
    const nearest = findNearestRoutePoint(this.routes, humans);
    if (!nearest) return change;

    const identityIndex = GUIDE_IDENTITIES.findIndex(
      (candidate) => candidate.playerId === identity.playerId,
    );
    const positioned = positionWithOffset(
      nearest.route,
      nearest.distanceAlongMeters,
      identityIndex * 45,
    );
    const sample = samplePreparedRoute(
      nearest.route,
      positioned.distanceAlongMeters,
      positioned.direction,
    );
    this.guides.set(identity.playerId, {
      identity,
      route: nearest.route,
      distanceAlongMeters: positioned.distanceAlongMeters,
      direction: positioned.direction,
      longitude: sample.coordinate[0],
      latitude: sample.coordinate[1],
      heading: sample.heading,
      lastMovementAt: now,
    });
    this.lastAdjustmentAt = now;
    change.added.push({ playerId: identity.playerId, routeId: nearest.route.id });
    return change;
  }

  advance(now = this.now()): void {
    for (const guide of this.guides.values()) {
      const elapsedMs = now - guide.lastMovementAt;
      if (elapsedMs < this.movementIntervalMs) continue;
      const movement = advancePingPong(
        guide.distanceAlongMeters,
        guide.direction,
        guide.identity.speedMps * (elapsedMs / 1_000),
        guide.route.totalLengthMeters,
      );
      const sample = samplePreparedRoute(guide.route, movement.distanceAlongMeters, movement.direction);
      guide.distanceAlongMeters = movement.distanceAlongMeters;
      guide.direction = movement.direction;
      guide.longitude = sample.coordinate[0];
      guide.latitude = sample.coordinate[1];
      guide.heading = sample.heading;
      guide.lastMovementAt = now;
    }
  }

  snapshots(serverTime = this.now()): GuideSnapshot[] {
    return [...this.guides.values()].map((guide) => ({
      playerId: guide.identity.playerId,
      nickname: guide.identity.nickname,
      body: guide.identity.body,
      color: guide.identity.color,
      longitude: guide.longitude,
      latitude: guide.latitude,
      heading: guide.heading,
      speed: guide.identity.speedMps,
      serverTime,
      actorType: 'guide',
    }));
  }

  ungreetedHumanIds(humans: readonly Pick<GuideHumanPosition, 'playerId'>[]): string[] {
    if (this.guides.size === 0) return [];
    return humans
      .map((human) => human.playerId)
      .filter((playerId) => !this.greetedHumanIds.has(playerId));
  }

  markGreeted(playerId: string): void {
    this.greetedHumanIds.add(playerId);
  }

  hasGreeted(playerId: string): boolean {
    return this.greetedHumanIds.has(playerId);
  }

  forgetHuman(playerId: string): void {
    this.greetedHumanIds.delete(playerId);
  }

  pruneGreetedHumans(retainedPlayerIds: ReadonlySet<string>): void {
    for (const playerId of this.greetedHumanIds) {
      if (!retainedPlayerIds.has(playerId)) this.greetedHumanIds.delete(playerId);
    }
  }

  clear(): string[] {
    const removed = [...this.guides.keys()];
    this.guides.clear();
    this.greetedHumanIds.clear();
    this.lastAdjustmentAt = null;
    return removed;
  }
}

function validateCoordinates(id: RaceRouteId, coordinates: readonly Coordinate[]): void {
  if (coordinates.length < 2) throw new Error(`Guide route ${id} requires at least two coordinates`);
  for (const coordinate of coordinates) {
    if (
      coordinate.length < 2 ||
      !Number.isFinite(coordinate[0]) ||
      !Number.isFinite(coordinate[1])
    ) {
      throw new Error(`Guide route ${id} contains an invalid coordinate`);
    }
  }
}

function prepareRoute(route: GuideRoute): PreparedRoute {
  validateCoordinates(route.id, route.coordinates);
  const coordinates = route.coordinates.map(([longitude, latitude]) => [
    longitude,
    latitude,
  ]) as Coordinate[];
  const cumulativeMeters = [0];
  for (let index = 1; index < coordinates.length; index += 1) {
    cumulativeMeters.push(
      cumulativeMeters[index - 1]! + distanceMeters(coordinates[index - 1]!, coordinates[index]!),
    );
  }
  const totalLengthMeters = cumulativeMeters.at(-1) ?? 0;
  if (totalLengthMeters <= 0) throw new Error(`Guide route ${route.id} has zero length`);
  return {
    ...route,
    coordinates,
    cumulativeMeters,
    totalLengthMeters,
  };
}

function findNearestRoutePoint(
  routes: readonly PreparedRoute[],
  humans: readonly GuideHumanPosition[],
): NearestRoutePoint | null {
  let nearest: NearestRoutePoint | null = null;
  for (const route of routes) {
    for (const human of humans) {
      const candidate = nearestPointOnPreparedRoute(route, [human.longitude, human.latitude]);
      if (!nearest || candidate.distanceToHumanMeters < nearest.distanceToHumanMeters) {
        nearest = { route, ...candidate };
      }
    }
  }
  return nearest;
}

function nearestPointOnPreparedRoute(
  route: PreparedRoute,
  point: Coordinate,
): Omit<NearestRoutePoint, 'route'> {
  let nearestDistance = Number.POSITIVE_INFINITY;
  let nearestDistanceAlong = 0;
  for (let index = 0; index < route.coordinates.length - 1; index += 1) {
    const start = route.coordinates[index]!;
    const end = route.coordinates[index + 1]!;
    const latitudeRadians = (((start[1] + end[1] + point[1]) / 3) * Math.PI) / 180;
    const longitudeScale = Math.max(0.01, Math.cos(latitudeRadians)) * 111_320;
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
    const candidateDistance = distanceMeters(point, projected);
    if (candidateDistance < nearestDistance) {
      nearestDistance = candidateDistance;
      const segmentLength =
        route.cumulativeMeters[index + 1]! - route.cumulativeMeters[index]!;
      nearestDistanceAlong = route.cumulativeMeters[index]! + segmentLength * fraction;
    }
  }
  return {
    distanceAlongMeters: nearestDistanceAlong,
    distanceToHumanMeters: nearestDistance,
  };
}

function positionWithOffset(
  route: PreparedRoute,
  anchorDistanceMeters: number,
  offsetMeters: number,
): { distanceAlongMeters: number; direction: 1 | -1 } {
  return advancePingPong(anchorDistanceMeters, 1, offsetMeters, route.totalLengthMeters);
}

function advancePingPong(
  initialDistance: number,
  initialDirection: 1 | -1,
  travelMeters: number,
  routeLengthMeters: number,
): { distanceAlongMeters: number; direction: 1 | -1 } {
  let distanceAlongMeters = Math.max(0, Math.min(routeLengthMeters, initialDistance));
  let direction = initialDirection;
  let remaining = Math.max(0, travelMeters);
  while (remaining > 0) {
    const distanceToBoundary =
      direction === 1 ? routeLengthMeters - distanceAlongMeters : distanceAlongMeters;
    if (distanceToBoundary === 0) {
      direction = direction === 1 ? -1 : 1;
      continue;
    }
    if (remaining <= distanceToBoundary) {
      distanceAlongMeters += remaining * direction;
      remaining = 0;
    } else {
      distanceAlongMeters = direction === 1 ? routeLengthMeters : 0;
      remaining -= distanceToBoundary;
      direction = direction === 1 ? -1 : 1;
    }
  }
  return { distanceAlongMeters, direction };
}

function samplePreparedRoute(
  route: PreparedRoute,
  distanceAlongMeters: number,
  direction: 1 | -1,
): { coordinate: Coordinate; heading: number } {
  const clampedDistance = Math.max(0, Math.min(route.totalLengthMeters, distanceAlongMeters));
  let segmentIndex = route.coordinates.length - 2;
  for (let index = 0; index < route.cumulativeMeters.length - 1; index += 1) {
    if (clampedDistance <= route.cumulativeMeters[index + 1]!) {
      segmentIndex = index;
      break;
    }
  }
  const start = route.coordinates[segmentIndex]!;
  const end = route.coordinates[segmentIndex + 1]!;
  const segmentStart = route.cumulativeMeters[segmentIndex]!;
  const segmentLength = route.cumulativeMeters[segmentIndex + 1]! - segmentStart;
  const fraction = segmentLength === 0 ? 0 : (clampedDistance - segmentStart) / segmentLength;
  const coordinate: Coordinate = [
    start[0] + (end[0] - start[0]) * fraction,
    start[1] + (end[1] - start[1]) * fraction,
  ];
  return {
    coordinate,
    heading: direction === 1 ? bearingDegrees(start, end) : bearingDegrees(end, start),
  };
}

function bearingDegrees(start: Coordinate, end: Coordinate): number {
  const startLatitude = (start[1] * Math.PI) / 180;
  const endLatitude = (end[1] * Math.PI) / 180;
  const longitudeDelta = ((end[0] - start[0]) * Math.PI) / 180;
  const y = Math.sin(longitudeDelta) * Math.cos(endLatitude);
  const x =
    Math.cos(startLatitude) * Math.sin(endLatitude) -
    Math.sin(startLatitude) * Math.cos(endLatitude) * Math.cos(longitudeDelta);
  return normalizeHeading((Math.atan2(y, x) * 180) / Math.PI);
}
