import { FlagCheckered } from '@phosphor-icons/react';
import { useEffect, useMemo, useState, type MutableRefObject } from 'react';
import type { RaceState } from '../../shared/contracts';
import { distanceMeters } from '../../shared/geo';
import { RACE_CONFIG, RACE_GATES } from '../../shared/world';
import type { VehicleState } from '../game/movement';

function formatTime(timeMs: number): string {
  const safe = Math.max(0, timeMs);
  const minutes = Math.floor(safe / 60_000);
  const seconds = Math.floor((safe % 60_000) / 1_000);
  const hundredths = Math.floor((safe % 1_000) / 10);
  return `${minutes}:${String(seconds).padStart(2, '0')}.${String(hundredths).padStart(2, '0')}`;
}

interface RacePanelProps {
  race: RaceState;
  selfId: string | null;
  localStateRef: MutableRefObject<VehicleState>;
  serverClockOffsetRef: MutableRefObject<number>;
  onJoin: () => void;
}

export function RacePanel({
  race,
  selfId,
  localStateRef,
  serverClockOffsetRef,
  onJoin,
}: RacePanelProps) {
  const [now, setNow] = useState(() => Date.now());
  const [distanceToStart, setDistanceToStart] = useState(() =>
    distanceMeters(
      [localStateRef.current.longitude, localStateRef.current.latitude],
      RACE_GATES[0].center,
    ),
  );
  const [joining, setJoining] = useState(false);

  useEffect(() => {
    const intervalId = window.setInterval(() => {
      setNow(Date.now());
      const local = localStateRef.current;
      const nextDistance = distanceMeters([local.longitude, local.latitude], RACE_GATES[0].center);
      setDistanceToStart((current) =>
        Math.abs(current - nextDistance) >= 1 ? nextDistance : current,
      );
    }, 250);
    return () => window.clearInterval(intervalId);
  }, [localStateRef]);

  useEffect(() => {
    if (race.status !== 'open') setJoining(false);
  }, [race.status]);

  useEffect(() => {
    if (!joining) return undefined;
    const timeoutId = window.setTimeout(() => setJoining(false), 3_000);
    return () => window.clearTimeout(timeoutId);
  }, [joining]);

  const participant = useMemo(
    () => race.participants.find((item) => item.playerId === selfId),
    [race.participants, selfId],
  );
  const serverNow = now + serverClockOffsetRef.current;
  const nearStart = distanceToStart <= RACE_CONFIG.joinRadiusMeters;
  const currentResults = useMemo(
    () => race.participants.filter((entry) => entry.status !== 'queued').sort((a, b) => {
      const aFinished = a.status === 'finished';
      const bFinished = b.status === 'finished';
      if (aFinished !== bFinished) return aFinished ? -1 : 1;
      return (a.finishTimeMs ?? Number.POSITIVE_INFINITY) - (b.finishTimeMs ?? Number.POSITIVE_INFINITY);
    }),
    [race.participants],
  );

  const joinButton = (
    <button
      className="race-join-button"
      type="button"
      data-testid="race-join"
      disabled={joining}
      onClick={() => {
        setJoining(true);
        onJoin();
      }}
    >
      {joining ? 'Solicitando entrada' : 'Unirme al sprint'}
    </button>
  );

  let content;
  if (race.status === 'countdown') {
    const seconds = Math.max(1, Math.ceil(((race.startsAt ?? serverNow) - serverNow) / 1_000));
    content = participant ? (
      <div className="race-countdown" aria-live="assertive">
        <strong>{seconds}</strong>
        <span>Prepará la salida</span>
      </div>
    ) : nearStart && race.participants.length < RACE_CONFIG.maxParticipants ? (
      joinButton
    ) : (
      <p className="race-wait">La parrilla está cerrada. Esperá el próximo sprint.</p>
    );
  } else if (race.status === 'running') {
    content = participant ? (
      <div className="race-running">
        <strong>{formatTime(serverNow - (race.startsAt ?? serverNow))}</strong>
        <span>Puertas {Math.min(participant.checkpoint, 6)}/6</span>
      </div>
    ) : (
      <p className="race-wait">Sprint en curso. La próxima salida abre pronto.</p>
    );
  } else if (race.status === 'results') {
    content = (
      <ol className="race-results" aria-label="Resultados del sprint">
        {currentResults.map((result, index) => (
          <li key={result.playerId} className={result.playerId === selfId ? 'is-self' : ''}>
            <span>{index + 1}. {result.nickname}</span>
            <strong>{result.finishTimeMs === undefined ? 'DNF' : formatTime(result.finishTimeMs)}</strong>
          </li>
        ))}
        {race.standings[0] && (
          <li className="session-best">
            <span>Mejor de sesión</span>
            <strong>{race.standings[0].nickname}</strong>
          </li>
        )}
      </ol>
    );
  } else if (nearStart) {
    content = joinButton;
  } else {
    content = (
      <p className="race-wait">Salida a {Math.round(distanceToStart)} m</p>
    );
  }

  return (
    <aside className="race-panel" data-testid="race-panel" data-race-state={race.status}>
      <div className="race-panel__title">
        <FlagCheckered size={19} weight="fill" aria-hidden="true" />
        <div>
          <strong>Sprint Centro</strong>
          <span>1,010 m</span>
        </div>
      </div>
      {content}
    </aside>
  );
}
