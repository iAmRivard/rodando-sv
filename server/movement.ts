import type {
  PlayerCorrection,
  PlayerSnapshot,
  PlayerStateInput,
} from '../shared/contracts.js';
import { distanceMeters, isWithinWorld, normalizeHeading } from '../shared/geo.js';
import { MAX_PLAYER_SPEED_MPS } from '../shared/world.js';

const POSITION_TOLERANCE_METERS = 5;
const MAX_VALIDATION_INTERVAL_SECONDS = 2;
const MAX_MOVEMENT_CREDIT_METERS =
  MAX_PLAYER_SPEED_MPS * MAX_VALIDATION_INTERVAL_SECONDS + POSITION_TOLERANCE_METERS;

export interface MovementAnchor {
  snapshot: PlayerSnapshot;
  lastSequence: number;
  lastAcceptedAt: number;
  movementCreditMeters: number;
}

export type MovementValidation =
  | {
      kind: 'accepted';
      sequence: number;
      snapshot: PlayerSnapshot;
      movementCreditMeters: number;
    }
  | { kind: 'ignored' }
  | { kind: 'corrected'; correction: PlayerCorrection };

function correction(
  reason: PlayerCorrection['reason'],
  snapshot: PlayerSnapshot,
): MovementValidation {
  return { kind: 'corrected', correction: { reason, state: { ...snapshot } } };
}

function hasFiniteState(input: PlayerStateInput): boolean {
  return (
    Number.isInteger(input.seq) &&
    input.seq >= 0 &&
    Number.isFinite(input.longitude) &&
    Number.isFinite(input.latitude) &&
    Number.isFinite(input.heading) &&
    Number.isFinite(input.speed) &&
    Number.isFinite(input.clientTime)
  );
}

export function validateMovement(
  anchor: MovementAnchor,
  input: PlayerStateInput,
  now: number,
): MovementValidation {
  if (!hasFiniteState(input)) return correction('invalid', anchor.snapshot);
  if (input.seq <= anchor.lastSequence) return { kind: 'ignored' };
  if (!isWithinWorld(input.longitude, input.latitude)) {
    return correction('bounds', anchor.snapshot);
  }
  if (Math.abs(input.speed) > MAX_PLAYER_SPEED_MPS) {
    return correction('speed', anchor.snapshot);
  }

  const elapsedSeconds = Math.min(
    Math.max((now - anchor.lastAcceptedAt) / 1_000, 0),
    MAX_VALIDATION_INTERVAL_SECONDS,
  );
  const allowedDistance = Math.min(
    MAX_MOVEMENT_CREDIT_METERS,
    Math.max(0, anchor.movementCreditMeters) + MAX_PLAYER_SPEED_MPS * elapsedSeconds,
  );
  const actualDistance = distanceMeters(
    [anchor.snapshot.longitude, anchor.snapshot.latitude],
    [input.longitude, input.latitude],
  );
  if (actualDistance > allowedDistance) {
    return correction('displacement', anchor.snapshot);
  }

  return {
    kind: 'accepted',
    sequence: input.seq,
    movementCreditMeters: Math.max(0, allowedDistance - actualDistance),
    snapshot: {
      ...anchor.snapshot,
      longitude: input.longitude,
      latitude: input.latitude,
      heading: normalizeHeading(input.heading),
      speed: input.speed,
      serverTime: now,
    },
  };
}
