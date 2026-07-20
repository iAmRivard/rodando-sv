import { beforeEach, describe, expect, it } from 'vitest';
import type { FreeRoamState } from '../../shared/contracts';
import {
  applyFreeRoamAward,
  applyFreeRoamDelta,
  claimFreeRoamOnboarding,
  loadFreeRoamBest,
  saveValidatedFreeRoamBest,
  visibleFreeRoamStandings,
} from '../../src/game/freeRoam';

class MemoryStorage implements Storage {
  private readonly values = new Map<string, string>();
  get length() { return this.values.size; }
  clear() { this.values.clear(); }
  getItem(key: string) { return this.values.get(key) ?? null; }
  key(index: number) { return [...this.values.keys()][index] ?? null; }
  removeItem(key: string) { this.values.delete(key); }
  setItem(key: string, value: string) { this.values.set(key, value); }
}

const initial: FreeRoamState = {
  enabled: true,
  revision: 2,
  serverTime: 1_000,
  streakWindowMs: 12_000,
  pickups: [
    {
      pickupId: 'old',
      kind: 'common',
      value: 1,
      longitude: -89.19,
      latitude: 13.7,
      expiresAt: 20_000,
    },
  ],
  standings: [
    {
      playerId: 'self',
      nickname: 'Vos',
      currentStreak: 2,
      bestStreak: 4,
      auraTier: 0,
      position: 4,
    },
  ],
  self: {
    playerId: 'self',
    nickname: 'Vos',
    currentStreak: 2,
    bestStreak: 4,
    auraTier: 0,
    position: 4,
    expiresAt: 12_000,
  },
};

describe('free-roam client state', () => {
  beforeEach(() => {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: new MemoryStorage(),
    });
  });

  it('applies ordered deltas and ignores stale revisions', () => {
    const delta = {
      revision: 3,
      serverTime: 1_100,
      removedPickupIds: ['old'],
      upsertedPickups: [
        {
          pickupId: 'new',
          kind: 'rare' as const,
          value: 3 as const,
          longitude: -89.18,
          latitude: 13.71,
          expiresAt: 21_000,
        },
      ],
      standings: [
        {
          playerId: 'self',
          nickname: 'Vos',
          currentStreak: 5,
          bestStreak: 7,
          auraTier: 5 as const,
          position: 2,
        },
      ],
    };

    const next = applyFreeRoamDelta(initial, delta, 'self');
    expect(next.pickups.map((pickup) => pickup.pickupId)).toEqual(['new']);
    expect(next.self).toMatchObject({ currentStreak: 5, bestStreak: 7, auraTier: 5 });
    expect(applyFreeRoamDelta(next, { ...delta, revision: 2 }, 'self')).toBe(next);
  });

  it('uses only server awards to update and persist the validated best', () => {
    const next = applyFreeRoamAward(initial, {
      pickupId: 'old',
      kind: 'common',
      value: 1,
      currentStreak: 5,
      bestStreak: 8,
      auraTier: 5,
      milestone: 5,
      serverTime: 1_200,
      expiresAt: 13_200,
    });

    expect(next.pickups).toHaveLength(0);
    expect(next.self).toMatchObject({ currentStreak: 5, bestStreak: 8, expiresAt: 13_200 });
    expect(next.standings[0]).toMatchObject({ currentStreak: 5, bestStreak: 8, auraTier: 5 });
    expect(saveValidatedFreeRoamBest(8)).toBe(8);
    expect(saveValidatedFreeRoamBest(3)).toBe(8);
    expect(loadFreeRoamBest()).toBe(8);
  });

  it('shows the top three plus the local player and claims onboarding once', () => {
    const standings = [1, 2, 3, 4].map((position) => ({
      playerId: position === 4 ? 'self' : `p${position}`,
      nickname: `P${position}`,
      currentStreak: 5 - position,
      bestStreak: 10 - position,
      auraTier: 0 as const,
      position,
    }));

    expect(visibleFreeRoamStandings(standings, 'self').map((entry) => entry.position))
      .toEqual([1, 2, 3, 4]);
    expect(claimFreeRoamOnboarding()).toBe(true);
    expect(claimFreeRoamOnboarding()).toBe(false);
  });
});
