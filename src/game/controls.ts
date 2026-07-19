import type { MutableRefObject } from 'react';
import { normalizeHeading } from '../../shared/geo';
import type { DriveInput } from './movement';

export const JOYSTICK_DEADZONE = 0.14;
export const JOYSTICK_FULL_THROTTLE_RADIUS = 0.75;

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(Math.max(value, minimum), maximum);
}

/** Converts a normalized screen vector (positive y is down) into north-up driving. */
export function screenVectorToDriveInput(
  x: number,
  y: number,
  brake = false,
): DriveInput {
  const length = Math.min(Math.hypot(x, y), 1);
  if (!Number.isFinite(length) || length <= JOYSTICK_DEADZONE) {
    return { throttle: 0, steering: 0, brake };
  }

  const magnitude = clamp(
    (length - JOYSTICK_DEADZONE)
      / (JOYSTICK_FULL_THROTTLE_RADIUS - JOYSTICK_DEADZONE),
    0,
    1,
  );
  const desiredHeading = normalizeHeading((Math.atan2(x, -y) * 180) / Math.PI);
  return { throttle: magnitude, steering: 0, brake, desiredHeading };
}

export interface ControlSources {
  keyboard: MutableRefObject<DriveInput>;
  touch: MutableRefObject<DriveInput>;
}

export function mergeDriveInputs(sources: ControlSources): DriveInput {
  const keyboard = sources.keyboard.current;
  const touch = sources.touch.current;
  if (touch.desiredHeading !== undefined && touch.throttle > 0) {
    return {
      throttle: touch.throttle,
      steering: 0,
      brake: keyboard.brake || touch.brake,
      desiredHeading: touch.desiredHeading,
    };
  }
  return {
    throttle:
      Math.abs(touch.throttle) > Math.abs(keyboard.throttle)
        ? touch.throttle
        : keyboard.throttle,
    steering:
      Math.abs(touch.steering) > Math.abs(keyboard.steering)
        ? touch.steering
        : keyboard.steering,
    brake: keyboard.brake || touch.brake,
  };
}

export function bindKeyboard(target: MutableRefObject<DriveInput>): () => void {
  const pressed = new Set<string>();
  const handled = new Set([
    'ArrowUp',
    'ArrowDown',
    'ArrowLeft',
    'ArrowRight',
    'KeyW',
    'KeyA',
    'KeyS',
    'KeyD',
    'Space',
  ]);

  const update = () => {
    const forward = pressed.has('ArrowUp') || pressed.has('KeyW');
    const backward = pressed.has('ArrowDown') || pressed.has('KeyS');
    const left = pressed.has('ArrowLeft') || pressed.has('KeyA');
    const right = pressed.has('ArrowRight') || pressed.has('KeyD');
    target.current = {
      throttle: Number(forward) - Number(backward),
      steering: Number(right) - Number(left),
      brake: pressed.has('Space'),
    };
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (!handled.has(event.code)) return;
    event.preventDefault();
    pressed.add(event.code);
    update();
  };
  const onKeyUp = (event: KeyboardEvent) => {
    if (!handled.has(event.code)) return;
    event.preventDefault();
    pressed.delete(event.code);
    update();
  };
  const clear = () => {
    pressed.clear();
    update();
  };

  window.addEventListener('keydown', onKeyDown, { passive: false });
  window.addEventListener('keyup', onKeyUp, { passive: false });
  window.addEventListener('blur', clear);
  return () => {
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    window.removeEventListener('blur', clear);
    clear();
  };
}
