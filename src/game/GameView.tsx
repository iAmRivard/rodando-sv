import { useCallback, useEffect, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import type {
  ClientToServerEvents,
  JoinProfile,
  PlayerSnapshot,
  RaceParticipantStatus,
  RaceState,
  ServerToClientEvents,
  WorldJoined,
} from '../../shared/contracts';
import { RACE_GATES } from '../../shared/world';
import { GameHud } from '../components/GameHud';
import { MobileControls } from '../components/MobileControls';
import { OffscreenIndicators } from '../components/OffscreenIndicators';
import { RacePanel } from '../components/RacePanel';
import { SystemOverlay } from '../components/SystemOverlay';
import { MapScene, type OffscreenPlayer } from '../map/MapScene';
import { useUiStore } from '../state/ui';
import { gameAudio } from './audio';
import { bindKeyboard, mergeDriveInputs } from './controls';
import { pushSnapshot, type PlayerBuffer } from './interpolation';
import { idleDriveInput, stepVehicle, type VehicleState } from './movement';
import {
  loadBestTime,
  loadResumeToken,
  saveBestTime,
  saveResumeToken,
} from './storage';

const INITIAL_STATE: VehicleState = {
  longitude: -89.1908911,
  latitude: 13.6962937,
  heading: 90,
  speed: 0,
};

const INITIAL_RACE: RaceState = {
  modeId: 'sprint-centro-v1',
  raceId: null,
  status: 'open',
  participants: [],
  gates: RACE_GATES,
  startsAt: null,
  deadlineAt: null,
  resultsUntil: null,
  standings: [],
};

interface GameViewProps {
  profile: JoinProfile;
  onLeave: () => void;
}

function stateFromJoined(payload: WorldJoined): VehicleState {
  const ownSnapshot = payload.players.find((player) => player.playerId === payload.selfId);
  if (ownSnapshot) {
    return {
      longitude: ownSnapshot.longitude,
      latitude: ownSnapshot.latitude,
      heading: ownSnapshot.heading,
      speed: ownSnapshot.speed,
    };
  }
  return {
    longitude: payload.spawn.longitude,
    latitude: payload.spawn.latitude,
    heading: payload.spawn.heading,
    speed: 0,
  };
}

export default function GameView({ profile, onLeave }: GameViewProps) {
  const localStateRef = useRef<VehicleState>({ ...INITIAL_STATE });
  const playerBuffersRef = useRef(new Map<string, PlayerBuffer>());
  const serverClockOffsetRef = useRef(0);
  const keyboardInputRef = useRef(idleDriveInput());
  const touchInputRef = useRef(idleDriveInput());
  const socketRef = useRef<Socket<ServerToClientEvents, ClientToServerEvents> | null>(null);
  const selfIdRef = useRef<string | null>(null);
  const canDriveRef = useRef(false);
  const sequenceRef = useRef(0);
  const previousRaceStatusRef = useRef<RaceState['status']>('open');
  const previousSelfRaceStatusRef = useRef<RaceParticipantStatus | undefined>(undefined);
  const serverFullRef = useRef(false);

  const [selfId, setSelfId] = useState<string | null>(null);
  const [onlineCount, setOnlineCount] = useState(0);
  const [race, setRace] = useState<RaceState>(INITIAL_RACE);
  const [bestTime, setBestTime] = useState<number | null>(() => loadBestTime());
  const [offscreenPlayers, setOffscreenPlayers] = useState<OffscreenPlayer[]>([]);
  const [recenterToken, setRecenterToken] = useState(0);
  const [mapAttempt, setMapAttempt] = useState(0);

  const connection = useUiStore((state) => state.connection);
  const mapStatus = useUiStore((state) => state.mapStatus);
  const systemError = useUiStore((state) => state.systemError);
  const setConnection = useUiStore((state) => state.setConnection);
  const setMapStatus = useUiStore((state) => state.setMapStatus);
  const setSystemError = useUiStore((state) => state.setSystemError);
  const resetUi = useUiStore((state) => state.reset);
  const currentParticipant = race.participants.find((item) => item.playerId === selfId);
  const canDrive = Boolean(selfId) && !(race.status === 'countdown' && currentParticipant);
  canDriveRef.current = canDrive;

  useEffect(() => {
    resetUi();
    setMapStatus('loading');
    return () => resetUi();
  }, [resetUi, setMapStatus]);

  useEffect(() => bindKeyboard(keyboardInputRef), []);

  useEffect(() => {
    let frameId = 0;
    let previousTime = performance.now();
    const tick = (now: number) => {
      const deltaSeconds = (now - previousTime) / 1_000;
      previousTime = now;
      const merged = mergeDriveInputs({ keyboard: keyboardInputRef, touch: touchInputRef });
      const input = canDriveRef.current ? merged : idleDriveInput();
      gameAudio.updateBrake(input.brake, localStateRef.current.speed);
      localStateRef.current = stepVehicle(localStateRef.current, input, deltaSeconds);
      gameAudio.updateEngine(localStateRef.current.speed);
      frameId = requestAnimationFrame(tick);
    };
    frameId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frameId);
  }, []);

  useEffect(() => {
    let disposed = false;
    let errorTimeout: number | undefined;
    setConnection('connecting');

    const socket: Socket<ServerToClientEvents, ClientToServerEvents> = io({
      path: '/socket.io/',
      autoConnect: true,
      reconnection: true,
      reconnectionAttempts: Number.POSITIVE_INFINITY,
      reconnectionDelay: 500,
      reconnectionDelayMax: 3_000,
      timeout: 8_000,
    });
    socketRef.current = socket;

    const joinWorld = () => {
      setConnection(selfIdRef.current ? 'reconnecting' : 'connecting');
      socket.emit('world:join', { ...profile, resumeToken: loadResumeToken() });
    };
    const onDisconnect = () => {
      if (!disposed) {
        setConnection(serverFullRef.current ? 'server-full' : socket.active ? 'reconnecting' : 'disconnected');
      }
    };
    const onConnectError = () => {
      if (!disposed) {
        setConnection(serverFullRef.current ? 'server-full' : selfIdRef.current ? 'reconnecting' : 'disconnected');
      }
    };
    const onReconnectAttempt = () => {
      if (!disposed) setConnection('reconnecting');
    };
    const onJoined = (payload: WorldJoined) => {
      selfIdRef.current = payload.selfId;
      serverFullRef.current = false;
      setSelfId(payload.selfId);
      localStateRef.current = stateFromJoined(payload);
      serverClockOffsetRef.current = payload.serverTime - Date.now();
      saveResumeToken(payload.resumeToken);
      playerBuffersRef.current.clear();
      payload.players.forEach((player) => {
        if (player.playerId === payload.selfId) return;
        const buffer: PlayerBuffer = { samples: [], lastSeenAt: performance.now() };
        pushSnapshot(buffer, player);
        playerBuffersRef.current.set(player.playerId, buffer);
      });
      setOnlineCount(Math.max(payload.players.length, 1));
      setRace(payload.race);
      setConnection('connected');
      setSystemError(null);
    };
    const onSnapshot = (payload: { serverTime: number; players: PlayerSnapshot[] }) => {
      const observedOffset = payload.serverTime - Date.now();
      serverClockOffsetRef.current = serverClockOffsetRef.current * 0.9 + observedOffset * 0.1;
      const activeRemoteIds = new Set<string>();
      payload.players.forEach((player) => {
        if (player.playerId === selfIdRef.current) return;
        activeRemoteIds.add(player.playerId);
        let buffer = playerBuffersRef.current.get(player.playerId);
        if (!buffer) {
          buffer = { samples: [], lastSeenAt: performance.now() };
          playerBuffersRef.current.set(player.playerId, buffer);
        }
        pushSnapshot(buffer, player);
      });
      playerBuffersRef.current.forEach((_buffer, playerId) => {
        if (!activeRemoteIds.has(playerId)) playerBuffersRef.current.delete(playerId);
      });
      setOnlineCount((current) => current === payload.players.length ? current : payload.players.length);
    };
    const onPlayerLeft = (playerId: string) => {
      playerBuffersRef.current.delete(playerId);
      setOnlineCount((current) => Math.max(0, current - 1));
    };
    const onCorrection: ServerToClientEvents['player:correction'] = (payload) => {
      localStateRef.current = {
        longitude: payload.state.longitude,
        latitude: payload.state.latitude,
        heading: payload.state.heading,
        speed: payload.state.speed,
      };
    };
    const onSystemError: ServerToClientEvents['system:error'] = (payload) => {
      setSystemError(payload);
      if (payload.code === 'SERVER_FULL') {
        serverFullRef.current = true;
        setConnection('server-full');
      }
      if (errorTimeout !== undefined) window.clearTimeout(errorTimeout);
      if (payload.recoverable) {
        errorTimeout = window.setTimeout(() => setSystemError(null), 4_500);
      }
    };

    socket.on('connect', joinWorld);
    socket.on('disconnect', onDisconnect);
    socket.on('connect_error', onConnectError);
    socket.io.on('reconnect_attempt', onReconnectAttempt);
    socket.on('world:joined', onJoined);
    socket.on('world:snapshot', onSnapshot);
    socket.on('player:left', onPlayerLeft);
    socket.on('player:correction', onCorrection);
    socket.on('race:state', setRace);
    socket.on('system:error', onSystemError);

    const networkInterval = window.setInterval(() => {
      if (!socket.connected || !selfIdRef.current) return;
      const state = localStateRef.current;
      sequenceRef.current += 1;
      socket.emit('player:state', {
        seq: sequenceRef.current,
        longitude: state.longitude,
        latitude: state.latitude,
        heading: state.heading,
        speed: state.speed,
        clientTime: Date.now(),
      });
    }, 100);

    return () => {
      disposed = true;
      window.clearInterval(networkInterval);
      if (errorTimeout !== undefined) window.clearTimeout(errorTimeout);
      socket.io.off('reconnect_attempt', onReconnectAttempt);
      socket.removeAllListeners();
      socket.disconnect();
      socketRef.current = null;
      selfIdRef.current = null;
      playerBuffersRef.current.clear();
    };
  }, [profile, setConnection, setSystemError]);

  useEffect(() => {
    if (race.status === 'countdown' && previousRaceStatusRef.current !== 'countdown') {
      gameAudio.play('countdown');
    }
    const ownParticipant = race.participants.find((item) => item.playerId === selfId);
    if (
      ownParticipant?.status === 'finished' &&
      previousSelfRaceStatusRef.current !== 'finished' &&
      ownParticipant.finishTimeMs !== undefined
    ) {
      gameAudio.play('finish');
      setBestTime(saveBestTime(ownParticipant.finishTimeMs));
    }
    previousSelfRaceStatusRef.current = ownParticipant?.status;
    previousRaceStatusRef.current = race.status;
  }, [race, selfId]);

  const mapReady = useCallback(() => setMapStatus('ready'), [setMapStatus]);
  const mapError = useCallback(() => setMapStatus('error'), [setMapStatus]);
  const updateOffscreen = useCallback((players: OffscreenPlayer[]) => setOffscreenPlayers(players), []);
  const recenter = useCallback(() => setRecenterToken((token) => token + 1), []);
  const leave = useCallback(() => {
    gameAudio.stop();
    onLeave();
  }, [onLeave]);

  return (
    <main className="game-screen" data-testid="game-screen">
      <MapScene
        key={mapAttempt}
        profile={profile}
        localStateRef={localStateRef}
        playerBuffersRef={playerBuffersRef}
        serverClockOffsetRef={serverClockOffsetRef}
        recenterToken={recenterToken}
        onReady={mapReady}
        onError={mapError}
        onOffscreenChange={updateOffscreen}
      />
      <GameHud
        stateRef={localStateRef}
        onlineCount={onlineCount}
        bestTime={bestTime}
        connected={connection === 'connected'}
        onRecenter={recenter}
        onLeave={leave}
      />
      <RacePanel
        race={race}
        selfId={selfId}
        localStateRef={localStateRef}
        serverClockOffsetRef={serverClockOffsetRef}
        onJoin={() => socketRef.current?.emit('race:join')}
      />
      <OffscreenIndicators players={offscreenPlayers} />
      <MobileControls
        inputRef={touchInputRef}
        disabled={!canDrive}
        onRecenter={recenter}
      />
      <SystemOverlay
        connection={connection}
        mapStatus={mapStatus}
        systemError={systemError}
        onRetryMap={() => {
          setMapStatus('loading');
          setMapAttempt((attempt) => attempt + 1);
        }}
        onLeave={leave}
      />
      <a
        className="osm-attribution"
        href="https://www.openstreetmap.org/copyright"
        target="_blank"
        rel="noreferrer"
      >
        © OpenStreetMap contributors
      </a>
    </main>
  );
}
