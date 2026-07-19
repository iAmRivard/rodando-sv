import { Crosshair, StopCircle } from '@phosphor-icons/react';
import { useRef, type MutableRefObject, type PointerEvent as ReactPointerEvent } from 'react';
import type { DriveInput } from '../game/movement';

interface MobileControlsProps {
  inputRef: MutableRefObject<DriveInput>;
  disabled: boolean;
  onRecenter: () => void;
}

export function MobileControls({ inputRef, disabled, onRecenter }: MobileControlsProps) {
  const baseRef = useRef<HTMLDivElement>(null);
  const knobRef = useRef<HTMLDivElement>(null);
  const pointerRef = useRef<number | null>(null);

  const resetJoystick = () => {
    pointerRef.current = null;
    inputRef.current = { ...inputRef.current, throttle: 0, steering: 0 };
    if (knobRef.current) knobRef.current.style.transform = 'translate3d(0, 0, 0)';
  };

  const updateJoystick = (event: ReactPointerEvent<HTMLDivElement>) => {
    const base = baseRef.current;
    const knob = knobRef.current;
    if (!base || !knob || disabled) return;
    const rect = base.getBoundingClientRect();
    const radius = Math.max(Math.min(rect.width, rect.height) * 0.34, 1);
    let x = (event.clientX - (rect.left + rect.width / 2)) / radius;
    let y = (event.clientY - (rect.top + rect.height / 2)) / radius;
    const length = Math.hypot(x, y);
    if (length > 1) {
      x /= length;
      y /= length;
    }
    inputRef.current = { ...inputRef.current, steering: x, throttle: -y };
    knob.style.transform = `translate3d(${x * radius}px, ${y * radius}px, 0)`;
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (disabled) return;
    pointerRef.current = event.pointerId;
    event.currentTarget.setPointerCapture(event.pointerId);
    updateJoystick(event);
  };

  return (
    <div className={`mobile-controls${disabled ? ' is-disabled' : ''}`} aria-label="Controles de manejo">
      <div
        ref={baseRef}
        className="joystick"
        role="application"
        aria-label="Joystick de manejo"
        onPointerDown={onPointerDown}
        onPointerMove={(event) => {
          if (pointerRef.current === event.pointerId) updateJoystick(event);
        }}
        onPointerUp={resetJoystick}
        onPointerCancel={resetJoystick}
        onLostPointerCapture={resetJoystick}
      >
        <span className="joystick__axis joystick__axis--vertical" />
        <span className="joystick__axis joystick__axis--horizontal" />
        <div ref={knobRef} className="joystick__knob" />
      </div>

      <div className="mobile-controls__actions">
        <button
          className="control-button control-button--recenter"
          type="button"
          onClick={onRecenter}
          aria-label="Centrar cámara"
        >
          <Crosshair size={25} weight="bold" aria-hidden="true" />
        </button>
        <button
          className="control-button control-button--brake"
          type="button"
          disabled={disabled}
          aria-label="Freno"
          onPointerDown={(event) => {
            event.currentTarget.setPointerCapture(event.pointerId);
            inputRef.current = { ...inputRef.current, brake: true };
          }}
          onPointerUp={() => {
            inputRef.current = { ...inputRef.current, brake: false };
          }}
          onPointerCancel={() => {
            inputRef.current = { ...inputRef.current, brake: false };
          }}
          onLostPointerCapture={() => {
            inputRef.current = { ...inputRef.current, brake: false };
          }}
        >
          <StopCircle size={27} weight="fill" aria-hidden="true" />
          <span>Freno</span>
        </button>
      </div>
    </div>
  );
}
