import { create } from 'zustand';
import type { SystemError } from '../../shared/contracts';

export type ConnectionStatus =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'disconnected'
  | 'server-full';
export type MapStatus = 'idle' | 'loading' | 'ready' | 'error';

interface UiState {
  connection: ConnectionStatus;
  mapStatus: MapStatus;
  systemError: SystemError | null;
  setConnection: (connection: ConnectionStatus) => void;
  setMapStatus: (mapStatus: MapStatus) => void;
  setSystemError: (systemError: SystemError | null) => void;
  reset: () => void;
}

export const useUiStore = create<UiState>((set) => ({
  connection: 'idle',
  mapStatus: 'idle',
  systemError: null,
  setConnection: (connection) => set({ connection }),
  setMapStatus: (mapStatus) => set({ mapStatus }),
  setSystemError: (systemError) => set({ systemError }),
  reset: () => set({ connection: 'idle', mapStatus: 'idle', systemError: null }),
}));
