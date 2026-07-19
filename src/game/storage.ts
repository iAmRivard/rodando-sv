import { CAR_BODIES, CAR_COLORS, type JoinProfile } from '../../shared/contracts';

const PROFILE_KEY = 'rodando-sv:profile';
const SESSION_KEY = 'rodando-sv:session:v1';
const LEGACY_RESUME_TOKEN_KEY = 'rodando-sv:resume-token';
const ROUTE_BESTS_KEY = 'rodando-sv:route-bests:v1';
const ROUTE_GHOSTS_KEY = 'rodando-sv:route-ghosts:v1';
const LEGACY_CENTRO_BEST_KEY = 'rodando-sv:sprint-centro-v1:best';

export const MAX_GHOST_SAMPLES = 500;

export interface StoredSession {
  resumeToken: string;
  roomCode: string;
}

export interface RoomUrlRequest {
  supplied: boolean;
  roomCode?: string;
}

export interface GhostSample {
  timeMs: number;
  longitude: number;
  latitude: number;
  heading: number;
}

export interface RouteGhost {
  timeMs: number;
  samples: GhostSample[];
}

type RouteBests = Record<string, number>;
type RouteGhosts = Record<string, RouteGhost>;

export const DEFAULT_PROFILE: JoinProfile = {
  nickname: '',
  body: 'torogoz',
  color: 'cielo',
};

function readRecord<T>(key: string): Record<string, T> {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? '{}') as unknown;
    return value && typeof value === 'object' && !Array.isArray(value)
      ? value as Record<string, T>
      : {};
  } catch {
    return {};
  }
}

export function normalizeRoomCode(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  const normalized = value.trim().toUpperCase();
  return /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$/.test(normalized) ? normalized : undefined;
}

export function roomCodeFromUrl(): string | undefined {
  if (typeof window === 'undefined') return undefined;
  return normalizeRoomCode(new URL(window.location.href).searchParams.get('sala'));
}

export function roomRequestFromUrl(href?: string): RoomUrlRequest {
  const source = href ?? (typeof window === 'undefined' ? undefined : window.location.href);
  if (!source) return { supplied: false };
  const raw = new URL(source).searchParams.get('sala');
  if (raw === null) return { supplied: false };
  const normalized = normalizeRoomCode(raw);
  return {
    supplied: true,
    roomCode: normalized ?? (raw.trim().toUpperCase().slice(0, 128) || 'INVALID'),
  };
}

export function replaceRoomCodeInUrl(roomCode: string): void {
  const normalized = normalizeRoomCode(roomCode);
  if (!normalized || typeof window === 'undefined') return;
  const url = new URL(window.location.href);
  url.searchParams.set('sala', normalized);
  window.history.replaceState(window.history.state, '', url);
}

export function roomInviteUrl(roomCode: string): string {
  const url = new URL(window.location.href);
  url.searchParams.set('sala', normalizeRoomCode(roomCode) ?? roomCode);
  url.hash = '';
  return url.toString();
}

export function loadProfile(): JoinProfile {
  try {
    const raw = localStorage.getItem(PROFILE_KEY);
    if (!raw) return DEFAULT_PROFILE;
    const value = JSON.parse(raw) as Partial<JoinProfile>;
    return {
      nickname: typeof value.nickname === 'string' ? value.nickname.slice(0, 18) : '',
      body: CAR_BODIES.includes(value.body as JoinProfile['body'])
        ? (value.body as JoinProfile['body'])
        : DEFAULT_PROFILE.body,
      color: CAR_COLORS.includes(value.color as JoinProfile['color'])
        ? (value.color as JoinProfile['color'])
        : DEFAULT_PROFILE.color,
    };
  } catch {
    return DEFAULT_PROFILE;
  }
}

export function saveProfile(profile: JoinProfile): void {
  localStorage.setItem(PROFILE_KEY, JSON.stringify({
    nickname: profile.nickname,
    body: profile.body,
    color: profile.color,
  }));
}

export function loadSession(roomCode?: string): StoredSession | undefined {
  try {
    const value = JSON.parse(localStorage.getItem(SESSION_KEY) ?? 'null') as Partial<StoredSession> | null;
    if (!value || typeof value.resumeToken !== 'string' || typeof value.roomCode !== 'string') {
      return undefined;
    }
    const storedRoom = normalizeRoomCode(value.roomCode);
    const requestedRoom = normalizeRoomCode(roomCode);
    if (!storedRoom || (requestedRoom && requestedRoom !== storedRoom)) return undefined;
    return { resumeToken: value.resumeToken, roomCode: storedRoom };
  } catch {
    return undefined;
  }
}

export function loadLegacyResumeToken(): string | undefined {
  return localStorage.getItem(LEGACY_RESUME_TOKEN_KEY) ?? undefined;
}

export function clearSession(): void {
  localStorage.removeItem(SESSION_KEY);
  localStorage.removeItem(LEGACY_RESUME_TOKEN_KEY);
}

export function saveSession(resumeToken: string, roomCode: string): void {
  const normalized = normalizeRoomCode(roomCode);
  if (!resumeToken || !normalized) return;
  localStorage.setItem(SESSION_KEY, JSON.stringify({ resumeToken, roomCode: normalized }));
  localStorage.removeItem(LEGACY_RESUME_TOKEN_KEY);
}

function loadRouteBests(): RouteBests {
  const bests = readRecord<number>(ROUTE_BESTS_KEY);
  const legacyCentro = Number(localStorage.getItem(LEGACY_CENTRO_BEST_KEY));
  if (
    Number.isFinite(legacyCentro)
    && legacyCentro > 0
    && !(Number.isFinite(bests['sprint-centro-v1']) && bests['sprint-centro-v1'] > 0)
  ) {
    bests['sprint-centro-v1'] = legacyCentro;
    localStorage.setItem(ROUTE_BESTS_KEY, JSON.stringify(bests));
  }
  return bests;
}

export function loadBestTime(routeId: string): number | null {
  const value = Number(loadRouteBests()[routeId]);
  return Number.isFinite(value) && value > 0 ? value : null;
}

export function saveBestTime(routeId: string, timeMs: number): number {
  const bests = loadRouteBests();
  const previous = Number(bests[routeId]);
  const best = Number.isFinite(previous) && previous > 0 ? Math.min(previous, timeMs) : timeMs;
  bests[routeId] = best;
  localStorage.setItem(ROUTE_BESTS_KEY, JSON.stringify(bests));
  return best;
}

function isGhostSample(value: unknown): value is GhostSample {
  if (!value || typeof value !== 'object') return false;
  const sample = value as Partial<GhostSample>;
  return [sample.timeMs, sample.longitude, sample.latitude, sample.heading]
    .every((part) => typeof part === 'number' && Number.isFinite(part));
}

export function loadRouteGhost(routeId: string): RouteGhost | null {
  const ghost = readRecord<unknown>(ROUTE_GHOSTS_KEY)[routeId];
  if (!ghost || typeof ghost !== 'object') return null;
  const candidate = ghost as Partial<RouteGhost>;
  if (
    typeof candidate.timeMs !== 'number'
    || !Number.isFinite(candidate.timeMs)
    || candidate.timeMs <= 0
    || !Array.isArray(candidate.samples)
  ) return null;
  const samples = candidate.samples.filter(isGhostSample).slice(0, MAX_GHOST_SAMPLES);
  return samples.length >= 2 ? { timeMs: candidate.timeMs, samples } : null;
}

export function saveRouteGhost(routeId: string, timeMs: number, samples: GhostSample[]): RouteGhost {
  const ghosts = readRecord<RouteGhost>(ROUTE_GHOSTS_KEY) as RouteGhosts;
  const ghost = {
    timeMs,
    samples: samples.filter(isGhostSample).slice(0, MAX_GHOST_SAMPLES),
  };
  ghosts[routeId] = ghost;
  localStorage.setItem(ROUTE_GHOSTS_KEY, JSON.stringify(ghosts));
  return ghost;
}
