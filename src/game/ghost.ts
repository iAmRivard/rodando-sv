import type { RaceRouteId } from '../../shared/contracts';
import type { GhostSample, RouteGhost } from './storage';

export interface GhostPlayback {
  routeId: RaceRouteId;
  startsAt: number | null;
  active: boolean;
  ghost: RouteGhost | null;
}

function interpolateHeading(from: number, to: number, amount: number): number {
  const delta = ((to - from + 540) % 360) - 180;
  return (from + delta * amount + 360) % 360;
}

export function sampleRouteGhost(ghost: RouteGhost, elapsedMs: number): GhostSample | null {
  const samples = ghost.samples;
  if (samples.length === 0 || elapsedMs < 0 || elapsedMs > ghost.timeMs + 800) return null;
  if (samples.length === 1 || elapsedMs <= samples[0].timeMs) return samples[0];

  for (let index = 1; index < samples.length; index += 1) {
    const next = samples[index];
    if (elapsedMs <= next.timeMs) {
      const previous = samples[index - 1];
      const span = Math.max(next.timeMs - previous.timeMs, 1);
      const amount = Math.min(Math.max((elapsedMs - previous.timeMs) / span, 0), 1);
      return {
        timeMs: elapsedMs,
        longitude: previous.longitude + (next.longitude - previous.longitude) * amount,
        latitude: previous.latitude + (next.latitude - previous.latitude) * amount,
        heading: interpolateHeading(previous.heading, next.heading, amount),
      };
    }
  }

  return samples.at(-1) ?? null;
}
