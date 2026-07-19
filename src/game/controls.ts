import type { MutableRefObject } from 'react';
import type { DriveInput } from './movement';

export interface ControlSources {
  keyboard: MutableRefObject<DriveInput>;
  touch: MutableRefObject<DriveInput>;
}

export function mergeDriveInputs(sources: ControlSources): DriveInput {
  const keyboard = sources.keyboard.current;
  const touch = sources.touch.current;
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
