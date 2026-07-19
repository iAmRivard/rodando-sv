import { FlagCheckered } from '@phosphor-icons/react';
import { useEffect, useMemo, useState, type MutableRefObject } from 'react';
import type { RaceParticipant, RaceState } from '../../shared/contracts';
import { RACE_CONFIG, RACE_ROUTES } from '../../shared/world';

function formatTime(timeMs: number): string {
  const safe = Math.max(0, timeMs);
  const minutes = Math.floor(safe / 60_000);
  const seconds = Math.floor((safe % 60_000) / 1_000);
  const hundredths = Math.floor((safe % 1_000) / 10);
  return `${minutes}:${String(seconds).padStart(2, '0')}.${String(hundredths).padStart(2, '0')}`;
}

function formatDistance(distance: number): string {
  return distance >= 1_000
    ? `${(distance / 1_000).toLocaleString('es-SV', { maximumFractionDigits: 1 })} km`
    : `${Math.round(distance)} m`;
}

function sortedResults(participants: RaceParticipant[]): RaceParticipant[] {
  return participants
    .filter((entry) => entry.status === 'finished' || entry.status === 'dnf')
    .sort((a, b) => {
      const aFinished = a.status === 'finished';
      const bFinished = b.status === 'finished';
      if (aFinished !== bFinished) return aFinished ? -1 : 1;
      return (a.finishTimeMs ?? Number.POSITIVE_INFINITY)
        - (b.finishTimeMs ?? Number.POSITIVE_INFINITY);
    });
}

interface RacePanelProps {
  race: RaceState;
  selfId: string | null;
  serverClockOffsetRef: MutableRefObject<number>;
  onJoin: () => void;
  onLeave: () => void;
}

export function RacePanel({
  race,
  selfId,
  serverClockOffsetRef,
  onJoin,
  onLeave,
}: RacePanelProps) {
  const [now, setNow] = useState(() => Date.now());
  const [joining, setJoining] = useState(false);

  useEffect(() => {
    const intervalId = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(intervalId);
  }, []);

  useEffect(() => {
    if (race.subscribedPlayerIds.includes(selfId ?? '')) setJoining(false);
  }, [race.subscribedPlayerIds, selfId]);

  useEffect(() => {
    if (!joining) return undefined;
    const timeoutId = window.setTimeout(() => setJoining(false), 3_000);
    return () => window.clearTimeout(timeoutId);
  }, [joining]);

  const participant = useMemo(
    () => race.participants.find((item) => item.playerId === selfId),
    [race.participants, selfId],
  );
  const subscribed = Boolean(selfId && race.subscribedPlayerIds.includes(selfId));
  const serverNow = now + serverClockOffsetRef.current;
  const gridLocked = race.gridLocksAt !== null && serverNow >= race.gridLocksAt;
  const nextRoute = RACE_ROUTES.find((route) => route.id === race.nextRouteId);
  const results = useMemo(() => sortedResults(race.participants), [race.participants]);
  const visibleResults = useMemo(() => {
    const topThree = results.slice(0, 3);
    const own = results.find((entry) => entry.playerId === selfId);
    return own && !topThree.some((entry) => entry.playerId === own.playerId)
      ? [...topThree, own]
      : topThree;
  }, [results, selfId]);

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
      {joining ? 'Anotando' : 'Competir'}
    </button>
  );

  let content;
  if (race.status === 'countdown') {
    const seconds = Math.max(1, Math.ceil(((race.startsAt ?? serverNow) - serverNow) / 1_000));
    content = participant && participant.status !== 'queued' ? (
      <div className="race-countdown" aria-live="assertive">
        <strong>{seconds}</strong>
        <span>Prepará la salida</span>
      </div>
    ) : subscribed ? (
      <p className="race-wait">Anotado para {nextRoute?.name ?? 'la próxima ruta'}.</p>
    ) : !gridLocked && race.participants.length < RACE_CONFIG.maxParticipants ? (
      joinButton
    ) : (
      <p className="race-wait">La parrilla cerró. Podés anotarte en la próxima apertura.</p>
    );
  } else if (race.status === 'running') {
    content = participant && participant.status !== 'queued' ? (
      <div className="race-running">
        <strong>{formatTime(serverNow - (race.startsAt ?? serverNow))}</strong>
        <span>Puertas {Math.min(participant.checkpoint, race.gates.length)}/{race.gates.length}</span>
      </div>
    ) : subscribed ? (
      <p className="race-wait">Anotado para {nextRoute?.name ?? 'la próxima ruta'}.</p>
    ) : (
      <>
        <p className="race-wait">Esta salida ya comenzó. Entrás en la próxima.</p>
        {joinButton}
      </>
    );
  } else if (race.status === 'results') {
    const nextGridSeconds = Math.max(0, Math.ceil(((race.resultsUntil ?? serverNow) - serverNow) / 1_000));
    content = (
      <>
        <ol className="race-results" aria-label="Resultados de la ruta">
          {visibleResults.map((result) => {
            const position = results.findIndex((entry) => entry.playerId === result.playerId) + 1;
            return (
              <li key={result.playerId} className={result.playerId === selfId ? 'is-self' : ''}>
                <span>{position}. {result.nickname}</span>
                <strong>{result.finishTimeMs === undefined ? 'DNF' : formatTime(result.finishTimeMs)}</strong>
              </li>
            );
          })}
          {visibleResults.length === 0 && <li><span>Sin llegadas registradas</span></li>}
        </ol>
        <p className="race-next">
          <span>{nextRoute?.name ?? 'Próxima ruta'}</span>
          <strong>Parrilla en {nextGridSeconds} s</strong>
        </p>
        {!subscribed && joinButton}
      </>
    );
  } else if (subscribed) {
    content = participant ? (
      <p className="race-wait">En parrilla. La serie continuará automáticamente.</p>
    ) : (
      <p className="race-wait">Anotado para la próxima salida.</p>
    );
  } else if (!gridLocked) {
    content = joinButton;
  } else if (gridLocked) {
    content = <p className="race-wait">Parrilla cerrada. Esperá la siguiente ruta.</p>;
  }

  return (
    <aside className="race-panel" data-testid="race-panel" data-race-state={race.status}>
      <div className="race-panel__title">
        <FlagCheckered size={19} weight="fill" aria-hidden="true" />
        <div>
          <strong>{race.routeName}</strong>
          <span>Ronda {race.roundNumber} · {formatDistance(race.routeLengthMeters)}</span>
        </div>
      </div>
      {content}
      {subscribed && (
        <button className="race-series-leave" type="button" data-testid="race-leave" onClick={onLeave}>
          Salir de la serie
        </button>
      )}
    </aside>
  );
}
