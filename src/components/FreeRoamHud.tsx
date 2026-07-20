import { CaretDown } from '@phosphor-icons/react';
import { useEffect, useMemo, useState } from 'react';
import type { FreeRoamState } from '../../shared/contracts';
import { visibleFreeRoamStandings } from '../game/freeRoam';

interface FreeRoamHudProps {
  freeRoam: FreeRoamState | null;
  selfId: string | null;
  storedBest: number;
  visible: boolean;
  showOnboarding: boolean;
  collapseToken: number;
  onExpandedChange: (expanded: boolean) => void;
  onDismissOnboarding: () => void;
}

export function FreeRoamHud({
  freeRoam,
  selfId,
  storedBest,
  visible,
  showOnboarding,
  collapseToken,
  onExpandedChange,
  onDismissOnboarding,
}: FreeRoamHudProps) {
  const [expanded, setExpanded] = useState(false);
  const rows = useMemo(
    () => visibleFreeRoamStandings(freeRoam?.standings ?? [], selfId),
    [freeRoam?.standings, selfId],
  );

  useEffect(() => {
    if (collapseToken > 0) setExpanded(false);
  }, [collapseToken]);

  useEffect(() => {
    onExpandedChange(expanded);
  }, [expanded, onExpandedChange]);

  if (!freeRoam?.enabled || !visible) return null;

  const currentStreak = freeRoam.self?.currentStreak ?? 0;
  const bestStreak = Math.max(storedBest, freeRoam.self?.bestStreak ?? 0);

  return (
    <>
      <section
        className={`free-roam-panel ${expanded ? 'is-expanded' : 'is-collapsed'}`}
        data-testid="free-roam-hud"
        aria-label="Racha SV"
      >
        <button
          className="free-roam-panel__toggle"
          data-testid="free-roam-toggle"
          type="button"
          aria-expanded={expanded}
          aria-controls="free-roam-ranking"
          onClick={() => {
            setExpanded((value) => !value);
            if (showOnboarding) onDismissOnboarding();
          }}
        >
          <span className="free-roam-panel__bolt" aria-hidden="true">⚡</span>
          <span>racha <strong>{currentStreak}</strong></span>
          <span className="free-roam-panel__separator" aria-hidden="true">·</span>
          <span>mejor <strong>{bestStreak}</strong></span>
          <CaretDown className="free-roam-panel__caret" size={13} weight="bold" aria-hidden="true" />
        </button>

        {expanded && (
          <div
            id="free-roam-ranking"
            className="free-roam-panel__content"
            data-testid="free-roam-ranking"
          >
            <div className="free-roam-panel__heading">
              <strong>Racha SV</strong>
              <span>mejores rachas</span>
            </div>
            <ol aria-label="Mejores rachas del paseo">
              {rows.map((standing) => (
                <li
                  key={standing.playerId}
                  className={standing.playerId === selfId ? 'is-self' : undefined}
                >
                  <span>
                    <b>{standing.position}</b>
                    {standing.playerId === selfId ? 'Vos' : standing.nickname}
                  </span>
                  <strong>{standing.bestStreak}</strong>
                </li>
              ))}
              {rows.length === 0 && <li className="is-empty">Todavía no hay rachas</li>}
            </ol>
          </div>
        )}
      </section>

      {showOnboarding && (
        <aside className="free-roam-onboarding" role="status" data-testid="free-roam-onboarding">
          <span aria-hidden="true">⚡</span>
          <div>
            <strong>Encendé tu racha</strong>
            <p>Recogé chispas turquesa. Las doradas valen 3 y cada una renueva el tiempo.</p>
          </div>
          <button type="button" onClick={onDismissOnboarding}>Entendido</button>
        </aside>
      )}
    </>
  );
}
