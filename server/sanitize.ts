import {
  CAR_BODIES,
  CAR_COLORS,
  CLIENT_METRIC_BUCKETS,
  CLIENT_METRIC_NAMES,
  QUICK_MESSAGE_IDS,
  SESSION_DEPTH_MILESTONES,
  type CarBody,
  type CarColor,
  type ClientMetric,
  type JoinProfile,
  type SocialAction,
  type WorldJoinRequest,
} from '../shared/contracts.js';

const allowedBodies = new Set<string>(CAR_BODIES);
const allowedColors = new Set<string>(CAR_COLORS);
const allowedQuickMessages = new Set<string>(QUICK_MESSAGE_IDS);
const allowedMetricNames = new Set<string>(CLIENT_METRIC_NAMES);
const allowedMetricBuckets = new Set<string>(CLIENT_METRIC_BUCKETS);
const allowedSessionDepthMilestones = new Set<string>(SESSION_DEPTH_MILESTONES);
const ROOM_CODE_PATTERN = /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8}$/;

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
  if (Object.prototype.hasOwnProperty.call(value, 'actorType')) return null;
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

export function sanitizeRoomCode(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const code = value.trim().toUpperCase();
  return ROOM_CODE_PATTERN.test(code) ? code : null;
}

export function parseWorldJoinRequest(value: unknown): WorldJoinRequest | null {
  if (!isRecord(value)) return null;
  const profile = parseJoinProfile(value);
  if (!profile) return null;
  if (value.roomCode === undefined || value.roomCode === null || value.roomCode === '') {
    return profile;
  }
  const roomCode = sanitizeRoomCode(value.roomCode);
  return roomCode ? { ...profile, roomCode } : null;
}

export function parseSocialAction(value: unknown): SocialAction | null {
  if (!isRecord(value)) return null;
  if (value.kind === 'horn') return { kind: 'horn' };
  if (
    value.kind === 'quick-message' &&
    typeof value.messageId === 'string' &&
    allowedQuickMessages.has(value.messageId)
  ) {
    return {
      kind: 'quick-message',
      messageId: value.messageId as Extract<SocialAction, { kind: 'quick-message' }>['messageId'],
    };
  }
  return null;
}

export function parseClientMetric(value: unknown): ClientMetric | null {
  if (
    !isRecord(value) ||
    typeof value.name !== 'string' ||
    !allowedMetricNames.has(value.name) ||
    (value.device !== 'mobile' && value.device !== 'desktop')
  ) {
    return null;
  }
  if (value.name === 'invite-shared') {
    if (value.bucket !== undefined || value.milestone !== undefined) return null;
    return { name: 'invite-shared', device: value.device };
  }
  if (value.name === 'session-depth') {
    if (
      value.bucket !== undefined ||
      typeof value.milestone !== 'string' ||
      !allowedSessionDepthMilestones.has(value.milestone)
    ) {
      return null;
    }
    return {
      name: 'session-depth',
      device: value.device,
      milestone: value.milestone as Extract<
        ClientMetric,
        { name: 'session-depth' }
      >['milestone'],
    };
  }
  if (
    value.milestone !== undefined ||
    typeof value.bucket !== 'string' ||
    !allowedMetricBuckets.has(value.bucket)
  ) {
    return null;
  }
  return {
    name: value.name as 'map-ready' | 'first-drive',
    device: value.device,
    bucket: value.bucket as Extract<
      ClientMetric,
      { name: 'map-ready' | 'first-drive' }
    >['bucket'],
  };
}
