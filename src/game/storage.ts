import { CAR_BODIES, CAR_COLORS, type JoinProfile } from '../../shared/contracts';

const PROFILE_KEY = 'rodando-sv:profile';
const RESUME_TOKEN_KEY = 'rodando-sv:resume-token';
const BEST_TIME_KEY = 'rodando-sv:sprint-centro-v1:best';

export const DEFAULT_PROFILE: JoinProfile = {
  nickname: '',
  body: 'torogoz',
  color: 'cielo',
};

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

export function loadResumeToken(): string | undefined {
  return localStorage.getItem(RESUME_TOKEN_KEY) ?? undefined;
}

export function saveResumeToken(token: string): void {
  localStorage.setItem(RESUME_TOKEN_KEY, token);
}

export function loadBestTime(): number | null {
  const value = Number(localStorage.getItem(BEST_TIME_KEY));
  return Number.isFinite(value) && value > 0 ? value : null;
}

export function saveBestTime(timeMs: number): number {
  const previous = loadBestTime();
  const best = previous === null ? timeMs : Math.min(previous, timeMs);
  localStorage.setItem(BEST_TIME_KEY, String(best));
  return best;
}
