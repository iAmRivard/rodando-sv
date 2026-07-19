import { describe, expect, it } from 'vitest';
import { loadServerConfig } from '../../server/config.js';
import { validateMovement } from '../../server/movement.js';
import { SlidingWindowRateLimiter } from '../../server/rate-limit.js';
import {
  parseClientMetric,
  parseJoinProfile,
  parseSocialAction,
  sanitizeNickname,
  sanitizeRoomCode,
} from '../../server/sanitize.js';
import type { PlayerSnapshot } from '../../shared/contracts.js';
import { moveCoordinate } from '../../shared/geo.js';

const baseSnapshot: PlayerSnapshot = {
  playerId: 'p1',
  actorType: 'human',
  nickname: 'Ana',
  body: 'torogoz',
  color: 'cielo',
  longitude: -89.19,
  latitude: 13.696,
  heading: 0,
  speed: 0,
  serverTime: 1_000,
};

describe('profile sanitation', () => {
  it('normalizes safe Unicode names and strips markup and controls', () => {
    expect(sanitizeNickname('  Mar\u00eda\n<script>  ')).toBe('Mar\u00eda script');
    expect(sanitizeNickname('A\u200bna')).toBe('Ana');
  });

  it('enforces the 2 to 18 character nickname range', () => {
    expect(sanitizeNickname('A')).toBeNull();
    expect(sanitizeNickname('1234567890123456789')).toBeNull();
    expect(sanitizeNickname('Jos\u00e9')).toBe('Jos\u00e9');
  });

  it('accepts only enumerated cosmetics and a bounded resume token', () => {
    expect(
      parseJoinProfile({ nickname: 'Luz', body: 'torogoz', color: 'bosque' }),
    ).toEqual({ nickname: 'Luz', body: 'torogoz', color: 'bosque' });
    expect(
      parseJoinProfile({ nickname: 'Luz', body: 'formula-1', color: 'bosque' }),
    ).toBeNull();
    expect(
      parseJoinProfile({ nickname: 'Luz', body: 'torogoz', color: '#fff' }),
    ).toBeNull();
    expect(
      parseJoinProfile({
        nickname: 'Luz',
        body: 'torogoz',
        color: 'bosque',
        actorType: 'guide',
      }),
    ).toBeNull();
  });

  it('validates room codes, social actions and closed client metrics', () => {
    expect(sanitizeRoomCode('abcdefgh')).toBe('ABCDEFGH');
    expect(sanitizeRoomCode('ABC1EFGH')).toBeNull();
    expect(parseSocialAction({ kind: 'horn' })).toEqual({ kind: 'horn' });
    expect(parseSocialAction({ kind: 'quick-message', messageId: 'good-game' })).toEqual({
      kind: 'quick-message',
      messageId: 'good-game',
    });
    expect(parseSocialAction({ kind: 'quick-message', messageId: 'free-text' })).toBeNull();
    expect(parseClientMetric({ name: 'map-ready', bucket: '1-3s', device: 'mobile' }))
      .toEqual({ name: 'map-ready', bucket: '1-3s', device: 'mobile' });
    expect(parseClientMetric({ name: 'map-ready', device: 'mobile' })).toBeNull();
    expect(
      parseClientMetric({
        name: 'invite-shared',
        bucket: '<1s',
        device: 'desktop',
      }),
    ).toBeNull();
    expect(
      parseClientMetric({
        name: 'session-depth',
        milestone: '5m',
        device: 'mobile',
      }),
    ).toEqual({ name: 'session-depth', milestone: '5m', device: 'mobile' });
    expect(
      parseClientMetric({
        name: 'session-depth',
        milestone: '30m',
        device: 'mobile',
      }),
    ).toBeNull();
  });
});

describe('movement validation', () => {
  it('accepts plausible ordered movement and normalizes heading', () => {
    const [longitude, latitude] = moveCoordinate(
      [baseSnapshot.longitude, baseSnapshot.latitude],
      90,
      2,
    );
    const result = validateMovement(
      {
        snapshot: baseSnapshot,
        lastSequence: 2,
        lastAcceptedAt: 1_000,
        movementCreditMeters: 5,
      },
      { seq: 3, longitude, latitude, heading: 450, speed: 8, clientTime: 1_100 },
      1_100,
    );
    expect(result.kind).toBe('accepted');
    if (result.kind === 'accepted') {
      expect(result.snapshot.heading).toBe(90);
      expect(result.snapshot.speed).toBe(8);
    }
  });

  it('ignores stale sequences and corrects impossible states', () => {
    expect(
      validateMovement(
        {
          snapshot: baseSnapshot,
          lastSequence: 4,
          lastAcceptedAt: 1_000,
          movementCreditMeters: 5,
        },
        { ...baseSnapshot, seq: 4, clientTime: 1_100 },
        1_100,
      ).kind,
    ).toBe('ignored');

    const [farLongitude, farLatitude] = moveCoordinate(
      [baseSnapshot.longitude, baseSnapshot.latitude],
      90,
      50,
    );
    const displaced = validateMovement(
      {
        snapshot: baseSnapshot,
        lastSequence: 4,
        lastAcceptedAt: 1_000,
        movementCreditMeters: 5,
      },
      {
        seq: 5,
        longitude: farLongitude,
        latitude: farLatitude,
        heading: 90,
        speed: 38,
        clientTime: 1_100,
      },
      1_100,
    );
    expect(displaced).toMatchObject({
      kind: 'corrected',
      correction: { reason: 'displacement' },
    });

    const outOfBounds = validateMovement(
      {
        snapshot: baseSnapshot,
        lastSequence: 4,
        lastAcceptedAt: 1_000,
        movementCreditMeters: 5,
      },
      {
        seq: 5,
        longitude: -100,
        latitude: 13.7,
        heading: 0,
        speed: 0,
        clientTime: 1_100,
      },
      1_100,
    );
    expect(outOfBounds).toMatchObject({
      kind: 'corrected',
      correction: { reason: 'bounds' },
    });

    const tooFast = validateMovement(
      {
        snapshot: baseSnapshot,
        lastSequence: 4,
        lastAcceptedAt: 1_000,
        movementCreditMeters: 5,
      },
      {
        seq: 5,
        longitude: baseSnapshot.longitude,
        latitude: baseSnapshot.latitude,
        heading: 0,
        speed: 39,
        clientTime: 1_100,
      },
      1_100,
    );
    expect(tooFast).toMatchObject({ kind: 'corrected', correction: { reason: 'speed' } });
  });

  it('accepts 38 m/s and rejects 39 m/s', () => {
    const anchor = {
      snapshot: baseSnapshot,
      lastSequence: 4,
      lastAcceptedAt: 1_000,
      movementCreditMeters: 5,
    };

    expect(validateMovement(
      anchor,
      {
        seq: 5,
        longitude: baseSnapshot.longitude,
        latitude: baseSnapshot.latitude,
        heading: 0,
        speed: 38,
        clientTime: 1_100,
      },
      1_100,
    ).kind).toBe('accepted');
    expect(validateMovement(
      anchor,
      {
        seq: 5,
        longitude: baseSnapshot.longitude,
        latitude: baseSnapshot.latitude,
        heading: 0,
        speed: 39,
        clientTime: 1_100,
      },
      1_100,
    )).toMatchObject({ kind: 'corrected', correction: { reason: 'speed' } });
  });

  it('does not renew the five meter tolerance on a sustained packet stream', () => {
    let snapshot = { ...baseSnapshot, serverTime: 0 };
    let lastSequence = -1;
    let lastAcceptedAt = 0;
    let movementCreditMeters = 5;
    let acceptedDistance = 0;

    for (let sequence = 0; sequence < 100; sequence += 1) {
      const coordinate = moveCoordinate(
        [snapshot.longitude, snapshot.latitude],
        90,
        5,
      );
      const now = (sequence + 1) * 100;
      const result = validateMovement(
        { snapshot, lastSequence, lastAcceptedAt, movementCreditMeters },
        {
          seq: sequence,
          longitude: coordinate[0],
          latitude: coordinate[1],
          heading: 90,
          speed: 38,
          clientTime: now,
        },
        now,
      );
      if (result.kind !== 'accepted') continue;
      snapshot = result.snapshot;
      lastSequence = result.sequence;
      lastAcceptedAt = now;
      movementCreditMeters = result.movementCreditMeters;
      acceptedDistance += 5;
    }

    expect(acceptedDistance).toBeLessThanOrEqual(385);
    expect(acceptedDistance).toBeGreaterThan(360);
  });
});

describe('server limits', () => {
  it('allows at most 15 messages in each rolling second', () => {
    const limiter = new SlidingWindowRateLimiter(15);
    for (let index = 0; index < 15; index += 1) {
      expect(limiter.accept(index * 10)).toBe(true);
    }
    expect(limiter.accept(999)).toBe(false);
    expect(limiter.accept(1_001)).toBe(true);
  });

  it('uses safe defaults when numeric environment values are invalid', () => {
    const config = loadServerConfig({
      MAX_PLAYERS: '0',
      SNAPSHOT_HZ: '500',
      RESUME_TTL_MS: 'not-a-number',
      LOG_LEVEL: 'verbose',
    });
    expect(config.maxPlayers).toBe(32);
    expect(config.lobbyCapacity).toBe(32);
    expect(config.snapshotHz).toBe(10);
    expect(config.resumeTtlMs).toBe(20_000);
    expect(config.guidesEnabled).toBe(false);
    expect(config.logLevel).toBe('info');

    const constrained = loadServerConfig({ MAX_PLAYERS: '4', LOBBY_CAPACITY: '32' });
    expect(constrained.lobbyCapacity).toBe(4);
  });

  it('parses the guides feature flag conservatively', () => {
    for (const value of ['1', 'true', 'TRUE', ' yes ', 'on']) {
      expect(loadServerConfig({ GUIDES_ENABLED: value }).guidesEnabled).toBe(true);
    }
    for (const value of ['0', 'false', 'FALSE', ' no ', 'off']) {
      expect(loadServerConfig({ GUIDES_ENABLED: value }).guidesEnabled).toBe(false);
    }
    expect(loadServerConfig({}).guidesEnabled).toBe(false);
    expect(loadServerConfig({ GUIDES_ENABLED: 'enabled' }).guidesEnabled).toBe(false);
  });
});
