import type { PlayerSnapshot } from '../../shared/contracts';

export interface PlayerBuffer {
  samples: PlayerSnapshot[];
  lastSeenAt: number;
}

const MAX_SAMPLES = 6;

export function pushSnapshot(buffer: PlayerBuffer, snapshot: PlayerSnapshot): void {
  const previous = buffer.samples.at(-1);
  if (previous && previous.serverTime === snapshot.serverTime) {
    buffer.samples[buffer.samples.length - 1] = snapshot;
  } else {
    buffer.samples.push(snapshot);
    if (buffer.samples.length > MAX_SAMPLES) buffer.samples.shift();
  }
  buffer.lastSeenAt = performance.now();
}

function lerp(a: number, b: number, amount: number): number {
  return a + (b - a) * amount;
}

function lerpHeading(a: number, b: number, amount: number): number {
  const delta = ((b - a + 540) % 360) - 180;
  return (a + delta * amount + 360) % 360;
}

export function samplePlayer(buffer: PlayerBuffer, targetServerTime: number): PlayerSnapshot | null {
  const samples = buffer.samples;
  if (samples.length === 0) return null;
  if (samples.length === 1 || targetServerTime <= samples[0].serverTime) return samples[0];

  for (let index = 1; index < samples.length; index += 1) {
    const next = samples[index];
    if (targetServerTime <= next.serverTime) {
      const previous = samples[index - 1];
      const span = Math.max(next.serverTime - previous.serverTime, 1);
      const amount = Math.min(Math.max((targetServerTime - previous.serverTime) / span, 0), 1);
      return {
        ...next,
        longitude: lerp(previous.longitude, next.longitude, amount),
        latitude: lerp(previous.latitude, next.latitude, amount),
        heading: lerpHeading(previous.heading, next.heading, amount),
        speed: lerp(previous.speed, next.speed, amount),
        serverTime: targetServerTime,
      };
    }
  }

  return samples.at(-1) ?? null;
}
