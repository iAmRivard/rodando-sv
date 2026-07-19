import {
  CAR_BODIES,
  CAR_COLORS,
  type CarBody,
  type CarColor,
  type JoinProfile,
} from '../shared/contracts.js';

const allowedBodies = new Set<string>(CAR_BODIES);
const allowedColors = new Set<string>(CAR_COLORS);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function sanitizeNickname(value: unknown): string | null {
  if (typeof value !== 'string') return null;

  const nickname = value
    .normalize('NFKC')
    .replace(/\p{Cc}/gu, ' ')
    .replace(/\p{Cf}/gu, '')
    .replace(/[^\p{L}\p{N}\p{M} _'’-]/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();
  const length = [...nickname].length;

  return length >= 2 && length <= 18 ? nickname : null;
}

export function parseJoinProfile(value: unknown): JoinProfile | null {
  if (!isRecord(value)) return null;
  const nickname = sanitizeNickname(value.nickname);
  if (
    nickname === null ||
    typeof value.body !== 'string' ||
    !allowedBodies.has(value.body) ||
    typeof value.color !== 'string' ||
    !allowedColors.has(value.color)
  ) {
    return null;
  }

  const profile: JoinProfile = {
    nickname,
    body: value.body as CarBody,
    color: value.color as CarColor,
  };
  if (typeof value.resumeToken === 'string' && value.resumeToken.length <= 128) {
    const token = value.resumeToken.trim();
    if (token.length >= 16) profile.resumeToken = token;
  }
  return profile;
}
