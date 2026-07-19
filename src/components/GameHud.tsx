import {
  ArrowCounterClockwise,
  Crosshair,
  ShareNetwork,
  SpeakerHigh,
  UsersThree,
} from '@phosphor-icons/react';
import { useEffect, useRef, useState, type MutableRefObject } from 'react';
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
  roomCapacity?: number;
  roomCode?: string;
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
  routeName,
  bestTime,
  connected,
  shareNotice,
  onInvite,
  onHorn,
  onRecenter,
  onLeave,
}: GameHudProps) {
  const [showJoystickHint, setShowJoystickHint] = useState(false);

  useEffect(() => {
    if (!connected) {
      setShowJoystickHint(false);
      return undefined;
    }
    const mobileQuery = window.matchMedia('(pointer: coarse), (max-width: 760px)');
    if (!mobileQuery.matches) return undefined;

    const storageKey = 'rodando:joystick-direction-hint:v1';
    try {
      if (window.localStorage.getItem(storageKey)) return undefined;
      window.localStorage.setItem(storageKey, 'seen');
    } catch {
      // Storage can be unavailable in private browsing; the hint still remains useful.
    }

    setShowJoystickHint(true);
    const timeoutId = window.setTimeout(() => setShowJoystickHint(false), 6_200);
    return () => window.clearTimeout(timeoutId);
  }, [connected]);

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
          <span>{onlineCount} rodando</span>
        </div>
        <div className="personal-best" title={routeName}>
          <small>Tu mejor</small>
          <strong>{formatBest(bestTime)}</strong>
        </div>
        <button className="hud-icon-button desktop-only" type="button" onClick={onHorn} aria-label="Tocar bocina">
          <SpeakerHigh size={20} weight="fill" aria-hidden="true" />
        </button>
        <div className="hud-action-wrap">
          <button className="hud-icon-button" type="button" onClick={onInvite} aria-label="Invitar al paseo">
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

      {showJoystickHint && (
        <div className="joystick-direction-hint" role="status" data-testid="joystick-direction-hint">
          <span aria-hidden="true">↗</span>
          <strong>Mové el joystick hacia donde querés ir</strong>
        </div>
      )}
    </div>
  );
}
