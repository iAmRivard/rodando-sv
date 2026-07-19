import { describe, expect, it } from 'vitest';
import { distanceMeters } from '../../shared/geo.js';
import {
  idleDriveInput,
  stepVehicle,
  VEHICLE_PHYSICS,
  type VehicleState,
} from '../../src/game/movement.js';

const start: VehicleState = {
  longitude: -89.1908911,
  latitude: 13.6962937,
  heading: 90,
  speed: 0,
};

describe('movimiento arcade', () => {
  it('acelera con escala geográfica real y respeta 26 m/s', () => {
    let state = start;
    for (let frame = 0; frame < 1_200; frame += 1) {
      state = stepVehicle(state, { throttle: 1, steering: 0, brake: false }, 1 / 60);
    }

    expect(state.speed).toBe(VEHICLE_PHYSICS.maxForwardSpeed);
    expect(state.speed).toBe(26);
    expect(distanceMeters([start.longitude, start.latitude], [state.longitude, state.latitude]))
      .toBeGreaterThan(400);
  });

  it('frena hasta detenerse sin cambiar de dirección', () => {
    const moving = { ...start, speed: 18 };
    let state = moving;
    for (let frame = 0; frame < 100; frame += 1) {
      state = stepVehicle(state, { throttle: 0, steering: 0, brake: true }, 1 / 60);
    }

    expect(state.speed).toBe(0);
    expect(state.longitude).toBeGreaterThan(moving.longitude);
  });

  it('invierte la dirección de giro cuando retrocede', () => {
    const forward = stepVehicle(
      { ...start, speed: 7 },
      { throttle: 0, steering: 1, brake: false },
      0.05,
    );
    const reverse = stepVehicle(
      { ...start, speed: -7 },
      { throttle: 0, steering: 1, brake: false },
      0.05,
    );

    expect(forward.heading).toBeGreaterThan(start.heading);
    expect(reverse.heading).toBeLessThan(start.heading);
  });

  it('acepta entrada neutra sin introducir aceleración', () => {
    const state = stepVehicle(start, idleDriveInput(), 0.05);
    expect(state.speed).toBe(0);
    expect(state.heading).toBe(start.heading);
    expect(state.longitude).toBeCloseTo(start.longitude, 10);
    expect(state.latitude).toBeCloseTo(start.latitude, 10);
  });
});
