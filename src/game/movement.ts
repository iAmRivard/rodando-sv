import { isWithinWorld, moveCoordinate, normalizeHeading } from '../../shared/geo';
import { MAX_PLAYER_SPEED_MPS } from '../../shared/world';

export interface VehicleState {
  longitude: number;
  latitude: number;
  heading: number;
  speed: number;
  /** Actual bearing of travel while the visual heading catches up to touch input. */
  travelHeading?: number;
}

export interface DriveInput {
  throttle: number;
  steering: number;
  brake: boolean;
  /** Absolute north-up heading used by screen-relative touch controls. */
  desiredHeading?: number;
}

export const VEHICLE_PHYSICS = {
  maxForwardSpeed: MAX_PLAYER_SPEED_MPS,
  maxReverseSpeed: 8,
  forwardAcceleration: 15,
  reverseAcceleration: 5.5,
  brakeDeceleration: 23,
  rollingDeceleration: 3.2,
  turnRateDegrees: 104,
  touchTurnRateDegrees: 330,
} as const;

function approach(value: number, target: number, amount: number): number {
  if (value < target) return Math.min(value + amount, target);
  if (value > target) return Math.max(value - amount, target);
  return target;
}

export function shortestHeadingDelta(from: number, to: number): number {
  return ((to - from + 540) % 360) - 180;
}

function turnTowardHeading(current: number, target: number, maximumDelta: number): number {
  const delta = shortestHeadingDelta(current, target);
  return normalizeHeading(current + Math.max(-maximumDelta, Math.min(delta, maximumDelta)));
}

export function stepVehicle(
  state: VehicleState,
  input: DriveInput,
  deltaSeconds: number,
): VehicleState {
  const dt = Math.min(Math.max(deltaSeconds, 0), 0.05);
  const desiredHeading = input.desiredHeading === undefined || !Number.isFinite(input.desiredHeading)
    ? undefined
    : normalizeHeading(input.desiredHeading);
  const throttle = desiredHeading === undefined
    ? Math.min(Math.max(input.throttle, -1), 1)
    : Math.min(Math.max(input.throttle, 0), 1);
  const steering = Math.min(Math.max(input.steering, -1), 1);
  const storedTravelHeading = state.travelHeading === undefined
    || !Number.isFinite(state.travelHeading)
    ? undefined
    : normalizeHeading(state.travelHeading);
  let speed = state.speed;

  if (input.brake) {
    speed = approach(speed, 0, VEHICLE_PHYSICS.brakeDeceleration * dt);
  } else if (throttle > 0) {
    const acceleration = speed < 0 ? VEHICLE_PHYSICS.brakeDeceleration : VEHICLE_PHYSICS.forwardAcceleration;
    speed = approach(speed, VEHICLE_PHYSICS.maxForwardSpeed * throttle, acceleration * dt);
  } else if (throttle < 0) {
    const acceleration = speed > 0 ? VEHICLE_PHYSICS.brakeDeceleration : VEHICLE_PHYSICS.reverseAcceleration;
    speed = approach(speed, VEHICLE_PHYSICS.maxReverseSpeed * throttle, acceleration * dt);
  } else {
    speed = approach(speed, 0, VEHICLE_PHYSICS.rollingDeceleration * dt);
  }

  const speedRatio = Math.min(Math.abs(speed) / 7, 1);
  const direction = speed < -0.05 ? -1 : 1;
  const keyboardControlsDirection = desiredHeading === undefined
    && (Math.abs(throttle) > 0.001 || Math.abs(steering) > 0.001);
  const smoothHeadingTarget = desiredHeading
    ?? (keyboardControlsDirection ? undefined : storedTravelHeading);
  const heading = smoothHeadingTarget === undefined
    ? normalizeHeading(
        state.heading + steering * VEHICLE_PHYSICS.turnRateDegrees * speedRatio * direction * dt,
      )
    : turnTowardHeading(
        state.heading,
        smoothHeadingTarget,
        VEHICLE_PHYSICS.touchTurnRateDegrees * dt,
      );
  // Touch movement follows the requested screen direction immediately while the
  // marker catches up visually. On release, momentum keeps that bearing. A new
  // keyboard direction explicitly hands control back to car-relative steering.
  const travelHeading = desiredHeading
    ?? (keyboardControlsDirection ? heading : storedTravelHeading ?? heading);
  const [longitude, latitude] = moveCoordinate(
    [state.longitude, state.latitude],
    travelHeading,
    speed * dt,
  );

  if (!isWithinWorld(longitude, latitude)) {
    return { ...state, heading, speed: 0, travelHeading };
  }

  return { longitude, latitude, heading, speed, travelHeading };
}

export function idleDriveInput(): DriveInput {
  return { throttle: 0, steering: 0, brake: false };
}
