import { NavigationArrow } from '@phosphor-icons/react';
import type { OffscreenPlayer } from '../map/MapScene';

function formatDistance(distance: number): string {
  if (distance < 1_000) return `${Math.round(distance)} m`;
  return `${(distance / 1_000).toFixed(1)} km`;
}

export function OffscreenIndicators({ players }: { players: OffscreenPlayer[] }) {
  return (
    <div className="offscreen-layer" aria-label="Jugadores fuera de pantalla">
      {players.map((player) => (
        <div
          key={player.playerId}
          className="offscreen-player"
          style={{ transform: `translate3d(${player.x}px, ${player.y}px, 0)` }}
        >
          <NavigationArrow
            size={18}
            weight="fill"
            style={{ transform: `rotate(${player.angle}deg)` }}
            aria-hidden="true"
          />
          <span>{player.nickname}</span>
          <small>{formatDistance(player.distance)}</small>
        </div>
      ))}
    </div>
  );
}
