import { CaretDown, FlagCheckered } from '@phosphor-icons/react';
import { useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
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

function formatDelta(timeMs: number): string {
  return `${(Math.abs(timeMs) / 1_000).toFixed(2)} s`;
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

type RaceStateWithQueue = RaceState & {
  heatCapacity?: number;
  queuedPlayerIds?: string[];
};

interface RacePanelProps {
  race: RaceStateWithQueue;
  selfId: string | null;
  serverClockOffsetRef: MutableRefObject<number>;
  previousBest?: number | null;
  bestTime?: number | null;
  collapseToken: number;
  onExpandedChange: (expanded: boolean) => void;
  onJoin: () => void;
  onLeave: () => void;
}

export function RacePanel({
  race,
  selfId,
  serverClockOffsetRef,
  previousBest,
  bestTime,
  collapseToken,
  onExpandedChange,
  onJoin,
  onLeave,
}: RacePanelProps) {
  const [now, setNow] = useState(() => Date.now());
  const [joining, setJoining] = useState(false);
  const [expanded, setExpanded] = useState(() => race.status !== 'open');
  const trackedRaceIdRef = useRef<string | null>(race.raceId);
  const bestAtRaceStartRef = useRef<number | null>(previousBest ?? bestTime ?? null);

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
  const queuedPlayerIds = race.queuedPlayerIds ?? [];
  const queuePosition = selfId ? queuedPlayerIds.indexOf(selfId) + 1 : 0;

  useEffect(() => {
    if (collapseToken > 0 && race.status === 'open' && !subscribed) {
      setExpanded(false);
    }
  }, [collapseToken, race.status, subscribed]);

  useEffect(() => {
    onExpandedChange(expanded);
  }, [expanded, onExpandedChange]);

  useEffect(() => {
    if (race.status !== 'open' || subscribed) {
      setExpanded(true);
    } else {
      setExpanded(false);
    }
  }, [race.status, subscribed]);

  useEffect(() => {
    if (race.raceId && race.raceId !== trackedRaceIdRef.current) {
      trackedRaceIdRef.current = race.raceId;
      bestAtRaceStartRef.current = previousBest ?? bestTime ?? null;
    } else if (race.status === 'open' && race.raceId === null) {
      bestAtRaceStartRef.current = previousBest ?? bestTime ?? null;
    }
  }, [bestTime, previousBest, race.raceId, race.status]);

  const serverNow = now + serverClockOffsetRef.current;
  const gridLocked = race.gridLocksAt !== null && serverNow >= race.gridLocksAt;
  const heatCapacity = race.heatCapacity ?? RACE_CONFIG.maxParticipants;
  const nextRoute = RACE_ROUTES.find((route) => route.id === race.nextRouteId);
  const results = useMemo(() => sortedResults(race.participants), [race.participants]);
  const ownResult = useMemo(
    () => results.find((entry) => entry.playerId === selfId),
    [results, selfId],
  );
  const visibleResults = useMemo(() => {
    const topThree = results.slice(0, 3);
    return ownResult && !topThree.some((entry) => entry.playerId === ownResult.playerId)
      ? [...topThree, ownResult]
      : topThree;
  }, [ownResult, results]);

  const personalDelta = useMemo(() => {
    if (!ownResult || ownResult.finishTimeMs === undefined) return null;
    const baseline = previousBest ?? bestAtRaceStartRef.current;
    if (baseline === null) return 'Primer tiempo guardado';
    const delta = baseline - ownResult.finishTimeMs;
    if (delta > 5) return `Mejoraste ${formatDelta(delta)}`;
    if (Math.abs(delta) <= 5) return 'Igualaste tu mejor tiempo';
    return `A ${formatDelta(delta)} de tu mejor`;
  }, [ownResult, previousBest]);

  let experienceState = 'Explorando';
  if (race.status === 'results') {
    experienceState = 'Resultados';
  } else if (race.status === 'running' && participant && participant.status !== 'queued') {
    experienceState = 'Corriendo';
  } else if (participant && participant.status !== 'queued') {
    experienceState = 'En parrilla';
  } else if (subscribed) {
    experienceState = queuePosition > 0 ? `En fila · #${queuePosition}` : 'En fila';
  }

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
      <p className="race-wait">
        {queuePosition > 0 ? `En fila #${queuePosition}. ` : ''}Entrás en {nextRoute?.name ?? 'la próxima ruta'}.
      </p>
    ) : !gridLocked && race.participants.length < heatCapacity ? (
      joinButton
    ) : (
      <p className="race-wait">La parrilla cerró. Podés anotarte para la siguiente manga.</p>
    );
  } else if (race.status === 'running') {
    content = participant && participant.status !== 'queued' ? (
      <div className="race-running">
        <strong>{formatTime(serverNow - (race.startsAt ?? serverNow))}</strong>
        <span>Puertas {Math.min(participant.checkpoint, race.gates.length)}/{race.gates.length}</span>
      </div>
    ) : subscribed ? (
      <p className="race-wait">
        {queuePosition > 0 ? `En fila #${queuePosition}. ` : ''}Entrás en {nextRoute?.name ?? 'la próxima ruta'}.
      </p>
    ) : (
      <>
        <p className="race-wait">Esta manga ya salió. Anotate para la siguiente.</p>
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
        {personalDelta && <p className="race-personal-delta">{personalDelta}</p>}
        <p className="race-next">
          <span>{nextRoute?.name ?? 'Próxima ruta'}</span>
          <strong>Parrilla en {nextGridSeconds} s</strong>
        </p>
        {!subscribed && joinButton}
      </>
    );
  } else if (subscribed) {
    content = participant ? (
      <p className="race-wait">En parrilla. Las carreras continúan automáticamente.</p>
    ) : (
      <p className="race-wait">
        {queuePosition > 0 ? `En fila #${queuePosition}. ` : ''}Te avisamos cuando se arme la parrilla.
      </p>
    );
  } else if (!gridLocked) {
    content = (
      <>
        <p className="race-wait">Mangas rápidas de hasta {heatCapacity}. Podés volver al paseo cuando querás.</p>
        {joinButton}
      </>
    );
  } else {
    content = <p className="race-wait">Parrilla cerrada. Esperá la siguiente ruta.</p>;
  }

  const canCollapse = race.status === 'open' && !subscribed;
  const panelHeading = (
    <>
      <FlagCheckered size={19} weight="fill" aria-hidden="true" />
      <span className="race-panel__heading">
        <strong>Carreras</strong>
        <small>{experienceState}</small>
      </span>
      {canCollapse && (
        <CaretDown className="race-panel__caret" size={17} weight="bold" aria-hidden="true" />
      )}
    </>
  );

  return (
    <aside
      className={`race-panel${expanded ? ' is-expanded' : ' is-collapsed'}`}
      data-testid="race-panel"
      data-race-state={race.status}
    >
      {canCollapse ? (
        <button
          className="race-panel__toggle race-panel__toggle--interactive"
          type="button"
          aria-expanded={expanded}
          aria-controls="race-panel-content"
          onClick={() => setExpanded((value) => !value)}
        >
          {panelHeading}
        </button>
      ) : (
        <div className="race-panel__toggle race-panel__toggle--static">
          {panelHeading}
        </div>
      )}

      {expanded && (
        <div id="race-panel-content" className="race-panel__content">
          <div className="race-panel__route">
            <strong>{race.routeName}</strong>
            <span>Ronda {race.roundNumber} · {formatDistance(race.routeLengthMeters)}</span>
          </div>
          {content}
          {subscribed && (
            <button className="race-series-leave" type="button" data-testid="race-leave" onClick={onLeave}>
              Volver al paseo
            </button>
          )}
        </div>
      )}
    </aside>
  );
}
