import {
  ArrowCounterClockwise,
  Crosshair,
  ShareNetwork,
  SpeakerHigh,
  UsersThree,
} from '@phosphor-icons/react';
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
  roomCapacity: number;
  roomCode: string;
  routeName: string;
  bestTime: number | null;
  connected: boolean;
  shareNotice: string;
  onInvite: () => void;
  onHorn: () => void;
  onRecenter: () => void;
  onLeave: () => void;
}

export function GameHud({
  stateRef,
  onlineCount,
  roomCapacity,
  roomCode,
  routeName,
  bestTime,
  connected,
  shareNotice,
  onInvite,
  onHorn,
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
          <span>{onlineCount}/{roomCapacity}</span>
        </div>
        {roomCode && (
          <div className="room-badge desktop-only" data-testid="room-code">
            <small>Sala</small>
            <strong>{roomCode}</strong>
          </div>
        )}
        <div className="personal-best" title={routeName}>
          <small>Tu mejor</small>
          <strong>{formatBest(bestTime)}</strong>
        </div>
        <button className="hud-icon-button desktop-only" type="button" onClick={onHorn} aria-label="Tocar bocina">
          <SpeakerHigh size={20} weight="fill" aria-hidden="true" />
        </button>
        <div className="hud-action-wrap">
          <button className="hud-icon-button" type="button" onClick={onInvite} aria-label="Invitar a la sala">
            <ShareNetwork size={20} weight="bold" aria-hidden="true" />
          </button>
          {shareNotice && <span className="share-feedback" role="status">{shareNotice}</span>}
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
        <span><kbd>H</kbd> bocina</span>
        <span><kbd>1 a 4</kbd> señales</span>
      </div>
    </div>
  );
}
