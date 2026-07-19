import { beforeEach, describe, expect, it } from 'vitest';
import { sampleRouteGhost } from '../../src/game/ghost';
import {
  MAX_GHOST_SAMPLES,
  claimDrivingModelNotice,
  loadBestTime,
  loadRouteGhost,
  roomRequestFromUrl,
  saveRouteGhost,
  type GhostSample,
  type RouteGhost,
} from '../../src/game/storage';

class MemoryStorage implements Storage {
  private readonly values = new Map<string, string>();

  get length(): number {
    return this.values.size;
  }

  clear(): void {
    this.values.clear();
  }

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  key(index: number): string | null {
    return [...this.values.keys()][index] ?? null;
  }

  removeItem(key: string): void {
    this.values.delete(key);
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
}

describe('local route ghost', () => {
  beforeEach(() => {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: new MemoryStorage(),
    });
  });

  it('interpolates position and takes the shortest turn across north', () => {
    const ghost: RouteGhost = {
      timeMs: 1_000,
      samples: [
        { timeMs: 0, longitude: -89.2, latitude: 13.7, heading: 350 },
        { timeMs: 1_000, longitude: -89.19, latitude: 13.71, heading: 10 },
      ],
    };

    expect(sampleRouteGhost(ghost, 500)).toEqual({
      timeMs: 500,
      longitude: -89.195,
      latitude: 13.705,
      heading: 0,
    });
    expect(sampleRouteGhost(ghost, 1_801)).toBeNull();
  });

  it('persists at most 500 validated samples for each route', () => {
    const samples: GhostSample[] = Array.from({ length: 600 }, (_, index) => ({
      timeMs: index * 200,
      longitude: -89.2 + index * 0.000001,
      latitude: 13.7,
      heading: index % 360,
    }));

    const saved = saveRouteGhost('sprint-escalon-v1', 88_000, samples);
    const loaded = loadRouteGhost('sprint-escalon-v1');

    expect(saved.samples).toHaveLength(MAX_GHOST_SAMPLES);
    expect(loaded?.samples).toHaveLength(MAX_GHOST_SAMPLES);
    expect(loaded?.timeMs).toBe(88_000);
  });

  it('starts v2 records fresh while preserving every previous storage entry', () => {
    localStorage.setItem('rodando-sv:sprint-centro-v1:best', '43210');
    localStorage.setItem('rodando-sv:route-bests:v1', JSON.stringify({
      'sprint-centro-v1': 41_000,
    }));
    localStorage.setItem('rodando-sv:route-ghosts:v1', JSON.stringify({
      'sprint-centro-v1': { timeMs: 41_000, samples: [] },
    }));

    expect(loadBestTime('sprint-centro-v1')).toBeNull();
    expect(loadBestTime('sprint-monumento-v1')).toBeNull();
    expect(localStorage.getItem('rodando-sv:sprint-centro-v1:best')).toBe('43210');
    expect(localStorage.getItem('rodando-sv:route-bests:v1')).toContain('41000');
    expect(localStorage.getItem('rodando-sv:route-ghosts:v1')).toContain('41000');
  });

  it('claims the new-driving notice only once without depending on old records', () => {
    expect(claimDrivingModelNotice()).toBe(true);
    expect(claimDrivingModelNotice()).toBe(false);
  });

  it('distinguishes an absent room from valid and malformed invite links', () => {
    expect(roomRequestFromUrl('https://rodando.test/')).toEqual({ supplied: false });
    expect(roomRequestFromUrl('https://rodando.test/?sala=abcdfghj')).toEqual({
      supplied: true,
      roomCode: 'ABCDFGHJ',
    });
    expect(roomRequestFromUrl('https://rodando.test/?sala=')).toEqual({
      supplied: true,
      roomCode: 'INVALID',
    });
  });
});
