import { describe, expect, it } from 'vitest';
import {
  JOYSTICK_DEADZONE,
  JOYSTICK_FULL_THROTTLE_RADIUS,
  mergeDriveInputs,
  screenVectorToDriveInput,
} from '../../src/game/controls.js';
import { idleDriveInput } from '../../src/game/movement.js';

function source<T>(current: T): { current: T } {
  return { current };
}

describe('control móvil relativo a la pantalla', () => {
  it.each([
    [0, -1, 0],
    [1, 0, 90],
    [0, 1, 180],
    [-1, 0, 270],
  ])('convierte el vector (%f, %f) al rumbo %i', (x, y, heading) => {
    const input = screenVectorToDriveInput(x, y);
    expect(input.desiredHeading).toBe(heading);
    expect(input.throttle).toBe(1);
    expect(input.steering).toBe(0);
  });

  it('calcula diagonales geográficas', () => {
    expect(screenVectorToDriveInput(1, -1).desiredHeading).toBe(45);
    expect(screenVectorToDriveInput(1, 1).desiredHeading).toBe(135);
    expect(screenVectorToDriveInput(-1, 1).desiredHeading).toBe(225);
    expect(screenVectorToDriveInput(-1, -1).desiredHeading).toBe(315);
  });

  it('aplica zona muerta remapeada y magnitud progresiva', () => {
    const neutral = screenVectorToDriveInput(JOYSTICK_DEADZONE, 0);
    const halfway = screenVectorToDriveInput(
      (JOYSTICK_FULL_THROTTLE_RADIUS + JOYSTICK_DEADZONE) / 2,
      0,
    );
    expect(neutral).toEqual(idleDriveInput());
    expect(halfway.throttle).toBeCloseTo(0.5, 8);
    expect(halfway.desiredHeading).toBe(90);
  });

  it('entrega aceleración completa desde el 75% del radio', () => {
    const threshold = screenVectorToDriveInput(JOYSTICK_FULL_THROTTLE_RADIUS, 0);
    const edge = screenVectorToDriveInput(1, 0);

    expect(JOYSTICK_FULL_THROTTLE_RADIUS).toBe(0.75);
    expect(threshold.throttle).toBe(1);
    expect(edge.throttle).toBe(1);
  });

  it('una entrada liberada o cancelada vuelve a neutro y cede al teclado', () => {
    const merged = mergeDriveInputs({
      keyboard: source({ throttle: 1, steering: -1, brake: false }),
      touch: source(idleDriveInput()),
    });
    expect(merged).toEqual({ throttle: 1, steering: -1, brake: false });
  });

  it('prioriza el rumbo táctil activo sin perder el freno', () => {
    const merged = mergeDriveInputs({
      keyboard: source({ throttle: -1, steering: 1, brake: true }),
      touch: source(screenVectorToDriveInput(-1, 0)),
    });
    expect(merged).toEqual({
      throttle: 1,
      steering: 0,
      brake: true,
      desiredHeading: 270,
    });
  });
});
