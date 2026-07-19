import { Warning, WifiSlash } from '@phosphor-icons/react';
import type { ConnectionStatus, MapStatus } from '../state/ui';
import type { SystemError } from '../../shared/contracts';

interface SystemOverlayProps {
  connection: ConnectionStatus;
  mapStatus: MapStatus;
  systemError: SystemError | null;
  onRetryMap: () => void;
  onLeave: () => void;
}

export function SystemOverlay({
  connection,
  mapStatus,
  systemError,
  onRetryMap,
  onLeave,
}: SystemOverlayProps) {
  if (mapStatus === 'error') {
    return (
      <div className="blocking-state" role="alert">
        <Warning size={30} weight="fill" aria-hidden="true" />
        <h2>No pudimos cargar el mapa</h2>
        <p>Revisá la conexión e intentá otra vez.</p>
        <button type="button" onClick={onRetryMap}>Reintentar</button>
      </div>
    );
  }

  if (connection === 'server-full') {
    return (
      <div className="blocking-state" role="alert">
        <WifiSlash size={30} weight="fill" aria-hidden="true" />
        <h2>El servidor está lleno</h2>
        <p>Hay 32 jugadores conectados. Probá de nuevo en un momento.</p>
        <button type="button" onClick={onLeave}>Volver</button>
      </div>
    );
  }

  const statusText = {
    idle: '',
    connecting: 'Conectando',
    connected: '',
    reconnecting: 'Reconectando',
    disconnected: 'Conexión perdida',
    'server-full': '',
  }[connection];

  return (
    <>
      {mapStatus === 'loading' && (
        <div className="map-loading" aria-live="polite">
          <span>Cargando mapa</span>
          <span className="loading-line" />
        </div>
      )}
      {statusText && (
        <div className={`connection-banner connection-banner--${connection}`} role="status">
          {statusText}
        </div>
      )}
      {systemError && (
        <div className="system-message" role="alert">
          {systemError.message}
        </div>
      )}
    </>
  );
}
