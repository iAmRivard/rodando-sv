import { ArrowCounterClockwise, Crosshair, UsersThree } from '@phosphor-icons/react';
import { useEffect, useRef, type MutableRefObject } from 'react';
import type { VehicleState } from '../game/movement';

function formatBest(timeMs: number | null): string {
  if (timeMs === null) return 'Sin tiempo';
  return `${(timeMs / 1_000).toFixed(2)} s`;
}

function SpeedReadout({ stateRef }: { stateRef: MutableRefObject<VehicleState> }) {
  const valueRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    let frameId = 0;
    let previous = '';
    const update = () => {
      const next = String(Math.round(Math.abs(stateRef.current.speed) * 3.6));
      if (valueRef.current && next !== previous) valueRef.current.textContent = next;
      previous = next;
      frameId = requestAnimationFrame(update);
    };
    frameId = requestAnimationFrame(update);
    return () => cancelAnimationFrame(frameId);
  }, [stateRef]);

  return (
    <div className="speed-readout" aria-label="Velocidad">
      <span ref={valueRef} className="speed-readout__value">0</span>
      <span className="speed-readout__unit">km/h</span>
    </div>
  );
}

interface GameHudProps {
  stateRef: MutableRefObject<VehicleState>;
  onlineCount: number;
  bestTime: number | null;
  connected: boolean;
  onRecenter: () => void;
  onLeave: () => void;
}

export function GameHud({
  stateRef,
  onlineCount,
  bestTime,
  connected,
  onRecenter,
  onLeave,
}: GameHudProps) {
  return (
    <div className="game-hud">
      <div className="hud-top-left">
        <div className="game-brand" aria-label="Rodando SV">
          <span>SV</span>
          <strong>RODANDO</strong>
        </div>
        <SpeedReadout stateRef={stateRef} />
      </div>

      <div className="hud-top-right">
        <div className="presence-count" data-testid="player-count" aria-live="polite">
          <span className={`semantic-status${connected ? ' is-online' : ''}`} aria-hidden="true" />
          <UsersThree size={18} weight="bold" aria-hidden="true" />
          <span>{onlineCount}</span>
        </div>
        <div className="personal-best">
          <small>Mejor sprint</small>
          <strong>{formatBest(bestTime)}</strong>
        </div>
        <button className="hud-icon-button desktop-only" type="button" onClick={onRecenter} aria-label="Centrar cámara">
          <Crosshair size={20} weight="bold" aria-hidden="true" />
        </button>
        <button className="hud-icon-button" type="button" onClick={onLeave} aria-label="Cambiar carro">
          <ArrowCounterClockwise size={20} weight="bold" aria-hidden="true" />
        </button>
      </div>

      <div className="desktop-drive-hint" aria-hidden="true">
        <span><kbd>WASD</kbd> manejar</span>
        <span><kbd>Espacio</kbd> frenar</span>
      </div>
    </div>
  );
}
