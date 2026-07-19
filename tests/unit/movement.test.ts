import { describe, expect, it } from 'vitest';
import { distanceMeters } from '../../shared/geo.js';
import {
  idleDriveInput,
  shortestHeadingDelta,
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
  it('acelera con escala geográfica real y respeta la velocidad máxima', () => {
    let state = start;
    for (let frame = 0; frame < 1_200; frame += 1) {
      state = stepVehicle(state, { throttle: 1, steering: 0, brake: false }, 1 / 60);
    }

    expect(state.speed).toBe(VEHICLE_PHYSICS.maxForwardSpeed);
    expect(VEHICLE_PHYSICS.maxForwardSpeed).toBe(38);
    expect(VEHICLE_PHYSICS.forwardAcceleration).toBe(15);
    expect(VEHICLE_PHYSICS.brakeDeceleration).toBe(23);
    expect(VEHICLE_PHYSICS.rollingDeceleration).toBe(3.2);
    expect(VEHICLE_PHYSICS.turnRateDegrees).toBe(104);
    expect(VEHICLE_PHYSICS.touchTurnRateDegrees).toBe(330);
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

  it.each([0, 90, 180, 270])(
    'mueve inmediatamente hacia el rumbo táctil %i sin depender del heading inicial',
    (desiredHeading) => {
      for (const heading of [0, 90, 180, 270]) {
        const initialDelta = Math.abs(shortestHeadingDelta(heading, desiredHeading));
        const state = stepVehicle(
          { ...start, heading },
          { throttle: 1, steering: 0, brake: false, desiredHeading },
          0.05,
        );
        const longitudeDelta = state.longitude - start.longitude;
        const latitudeDelta = state.latitude - start.latitude;

        if (desiredHeading === 0) expect(latitudeDelta).toBeGreaterThan(0);
        if (desiredHeading === 90) expect(longitudeDelta).toBeGreaterThan(0);
        if (desiredHeading === 180) expect(latitudeDelta).toBeLessThan(0);
        if (desiredHeading === 270) expect(longitudeDelta).toBeLessThan(0);
        if (initialDelta === 0) {
          expect(state.heading).toBe(desiredHeading);
        } else {
          expect(Math.abs(shortestHeadingDelta(state.heading, desiredHeading)))
            .toBeLessThan(initialDelta);
        }
      }
    },
  );

  it('mantiene movimiento diagonal directo mientras suaviza la rotación visual', () => {
    const state = stepVehicle(
      { ...start, heading: 180 },
      { throttle: 1, steering: 0, brake: false, desiredHeading: 45 },
      0.05,
    );

    expect(state.longitude).toBeGreaterThan(start.longitude);
    expect(state.latitude).toBeGreaterThan(start.latitude);
    expect(state.heading).not.toBe(45);
    expect(Math.abs(shortestHeadingDelta(state.heading, 45))).toBeLessThan(135);
  });

  it('conserva el rumbo real al soltar un giro táctil breve', () => {
    const touched = stepVehicle(
      { ...start, heading: 90 },
      { throttle: 1, steering: 0, brake: false, desiredHeading: 0 },
      0.05,
    );
    const released = stepVehicle(touched, idleDriveInput(), 0.05);

    expect(touched.travelHeading).toBe(0);
    expect(released.travelHeading).toBe(0);
    expect(released.latitude).toBeGreaterThan(touched.latitude);
    expect(released.longitude).toBeCloseTo(touched.longitude, 11);
    expect(Math.abs(shortestHeadingDelta(released.heading, 0)))
      .toBeLessThan(Math.abs(shortestHeadingDelta(touched.heading, 0)));
  });

  it('devuelve el control al teclado con movimiento relativo al carro', () => {
    const touched = stepVehicle(
      { ...start, heading: 180 },
      { throttle: 1, steering: 0, brake: false, desiredHeading: 0 },
      0.05,
    );
    const released = stepVehicle(touched, idleDriveInput(), 0.05);
    const keyboard = stepVehicle(
      released,
      { throttle: 1, steering: 0, brake: false },
      0.05,
    );

    expect(released.travelHeading).toBe(0);
    expect(keyboard.travelHeading).toBe(keyboard.heading);
    expect(keyboard.latitude).toBeLessThan(released.latitude);
    expect(keyboard.longitude).toBeGreaterThan(released.longitude);
  });
});
