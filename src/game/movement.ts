import { isWithinWorld, moveCoordinate, normalizeHeading } from '../../shared/geo';
import { MAX_PLAYER_SPEED_MPS } from '../../shared/world';

export interface VehicleState {
  longitude: number;
  latitude: number;
  heading: number;
  speed: number;
}

export interface DriveInput {
  throttle: number;
  steering: number;
  brake: boolean;
}

export const VEHICLE_PHYSICS = {
  maxForwardSpeed: MAX_PLAYER_SPEED_MPS,
  maxReverseSpeed: 8,
  forwardAcceleration: 9,
  reverseAcceleration: 5.5,
  brakeDeceleration: 14,
  rollingDeceleration: 2.6,
  turnRateDegrees: 92,
} as const;

function approach(value: number, target: number, amount: number): number {
  if (value < target) return Math.min(value + amount, target);
  if (value > target) return Math.max(value - amount, target);
  return target;
}

export function stepVehicle(
  state: VehicleState,
  input: DriveInput,
  deltaSeconds: number,
): VehicleState {
  const dt = Math.min(Math.max(deltaSeconds, 0), 0.05);
  const throttle = Math.min(Math.max(input.throttle, -1), 1);
  const steering = Math.min(Math.max(input.steering, -1), 1);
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
  const heading = normalizeHeading(
    state.heading + steering * VEHICLE_PHYSICS.turnRateDegrees * speedRatio * direction * dt,
  );
  const [longitude, latitude] = moveCoordinate(
    [state.longitude, state.latitude],
    heading,
    speed * dt,
  );

  if (!isWithinWorld(longitude, latitude)) {
    return { ...state, heading, speed: 0 };
  }

  return { longitude, latitude, heading, speed };
}

export function idleDriveInput(): DriveInput {
  return { throttle: 0, steering: 0, brake: false };
}
