import { useCallback, useEffect, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import type {
  ClientMetric,
  ClientMetricBucket,
  ClientToServerEvents,
  FreeRoamAward,
  FreeRoamDelta,
  FreeRoamState,
  JoinProfile,
  PlayerSnapshot,
  RaceParticipantStatus,
  RaceRouteId,
  RaceState,
  SessionDepthMilestone,
  ServerToClientEvents,
  SocialAction,
  SocialSignal,
  WorldJoined,
  WorldJoinRequest,
} from '../../shared/contracts';
import {
  LOBBY_CAPACITY,
  MAX_PLAYER_SPEED_MPS,
  RACE_CONFIG,
  RACE_ROUTES,
} from '../../shared/world';
import { FreeRoamHud } from '../components/FreeRoamHud';
import { GameHud } from '../components/GameHud';
import { MobileControls } from '../components/MobileControls';
import { OffscreenIndicators } from '../components/OffscreenIndicators';
import { RacePanel } from '../components/RacePanel';
import { SystemOverlay } from '../components/SystemOverlay';
import {
  MapScene,
  type DriveFeedback,
  type OffscreenPlayer,
} from '../map/MapScene';
import { useUiStore } from '../state/ui';
import { gameAudio } from './audio';
import { bindKeyboard, mergeDriveInputs } from './controls';
import {
  applyFreeRoamAward,
  applyFreeRoamDelta,
  claimFreeRoamOnboarding,
  loadFreeRoamBest,
  saveValidatedFreeRoamBest,
} from './freeRoam';
import type { GhostPlayback } from './ghost';
import { pushSnapshot, type PlayerBuffer } from './interpolation';
import { idleDriveInput, stepVehicle, type VehicleState } from './movement';
import { bindSocialKeyboard } from './social';
import {
  MAX_GHOST_SAMPLES,
  claimDrivingModelNotice,
  clearSession,
  loadBestTime,
  loadLegacyResumeToken,
  loadRouteGhost,
  loadSession,
  replaceRoomCodeInUrl,
  roomInviteUrl,
  saveBestTime,
  saveRouteGhost,
  saveSession,
  type GhostSample,
} from './storage';

const INITIAL_STATE: VehicleState = {
  longitude: -89.1908911,
  latitude: 13.6962937,
  heading: 90,
  speed: 0,
};

const firstRoute = RACE_ROUTES[0];
const secondRoute = RACE_ROUTES[1];

const INITIAL_RACE: RaceState = {
  modeId: RACE_CONFIG.modeId,
  routeId: firstRoute.id,
  routeName: firstRoute.name,
  routeLengthMeters: firstRoute.lengthMeters,
  nextRouteId: secondRoute.id,
  roundNumber: 1,
  raceId: null,
  status: 'open',
  heatCapacity: RACE_CONFIG.maxParticipants,
  participants: [],
  queuedPlayerIds: [],
  gates: firstRoute.gates,
  startsAt: null,
  gridLocksAt: null,
  deadlineAt: null,
  resultsUntil: null,
  subscribedPlayerIds: [],
  standings: [],
};

interface GameViewProps {
  profile: JoinProfile;
  requestedRoomCode?: string;
  requestedRoomIsInvite: boolean;
  onRoomResolved: (roomCode: string) => void;
  onLeave: () => void;
}

interface GhostRecording {
  raceId: string;
  routeId: RaceRouteId;
  startsAt: number;
  lastSampleAt: number;
  samples: GhostSample[];
}

interface CheckpointFeedback {
  id: number;
  title: string;
  detail: string;
}

type ClientMetricInput =
  | { name: 'map-ready' | 'first-drive'; bucket: ClientMetricBucket }
  | { name: 'invite-shared' }
  | { name: 'session-depth'; milestone: SessionDepthMilestone };

function clientMetricKey(metric: ClientMetric | ClientMetricInput): string {
  return metric.name === 'session-depth'
    ? `${metric.name}:${metric.milestone}`
    : metric.name;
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

function metricBucket(elapsedMs: number): ClientMetricBucket {
  if (elapsedMs < 1_000) return '<1s';
  if (elapsedMs < 3_000) return '1-3s';
  if (elapsedMs < 5_000) return '3-5s';
  return '>5s';
}

function deviceKind(): ClientMetric['device'] {
  return window.matchMedia('(pointer: coarse)').matches || window.innerWidth <= 760
    ? 'mobile'
    : 'desktop';
}

async function copyInviteUrl(url: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(url);
    return;
  }
  const textarea = document.createElement('textarea');
  textarea.value = url;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.append(textarea);
  textarea.select();
  const copied = document.execCommand('copy');
  textarea.remove();
  if (!copied) throw new Error('Clipboard unavailable');
}

export default function GameView({
  profile,
  requestedRoomCode,
  requestedRoomIsInvite,
  onRoomResolved,
  onLeave,
}: GameViewProps) {
  const initialStoredSession = loadSession(requestedRoomCode);
  const localStateRef = useRef<VehicleState>({ ...INITIAL_STATE });
  const driveFeedbackRef = useRef<DriveFeedback>({ skidding: false, speedRatio: 0 });
  const playerBuffersRef = useRef(new Map<string, PlayerBuffer>());
  const socialSignalsRef = useRef(new Map<string, SocialSignal>());
  const serverClockOffsetRef = useRef(0);
  const keyboardInputRef = useRef(idleDriveInput());
  const touchInputRef = useRef(idleDriveInput());
  const socketRef = useRef<Socket<ServerToClientEvents, ClientToServerEvents> | null>(null);
  const selfIdRef = useRef<string | null>(null);
  const joinedRef = useRef(false);
  const canDriveRef = useRef(false);
  const sequenceRef = useRef(0);
  const previousRaceStatusRef = useRef<RaceState['status']>('open');
  const previousSelfRaceStatusRef = useRef<RaceParticipantStatus | undefined>(undefined);
  const previousCheckpointRef = useRef(-1);
  const serverFullRef = useRef(false);
  const activeRoomCodeRef = useRef(requestedRoomCode ?? initialStoredSession?.roomCode);
  const lastJoinRoomRef = useRef<string | undefined>(activeRoomCodeRef.current);
  const fallbackFromRoomRef = useRef<string | null>(null);
  const requestedRoomIsInviteRef = useRef(requestedRoomIsInvite);
  requestedRoomIsInviteRef.current = requestedRoomIsInvite;
  const joinPublicRoomRef = useRef<() => void>(() => undefined);
  const ghostRecordingRef = useRef<GhostRecording | null>(null);
  const ghostPlaybackRef = useRef<GhostPlayback>({
    routeId: INITIAL_RACE.routeId,
    startsAt: null,
    active: false,
    ghost: loadRouteGhost(INITIAL_RACE.routeId),
  });
  const freeRoamRef = useRef<FreeRoamState | null>(null);
  const metricStartedAtRef = useRef(performance.now());
  const activeSessionMsRef = useRef(0);
  const sentMetricsRef = useRef(new Set<string>());
  const pendingMetricsRef = useRef(new Map<string, ClientMetric>());
  const firstDriveRecordedRef = useRef(false);
  const lastHornAtRef = useRef(Number.NEGATIVE_INFINITY);
  const lastQuickMessageAtRef = useRef(Number.NEGATIVE_INFINITY);
  const feedbackTimerRef = useRef<number | undefined>(undefined);
  const noticeTimerRef = useRef<number | undefined>(undefined);
  const shareTimerRef = useRef<number | undefined>(undefined);

  const [selfId, setSelfId] = useState<string | null>(null);
  const [onlineCount, setOnlineCount] = useState(0);
  const [roomCode, setRoomCode] = useState(activeRoomCodeRef.current ?? '');
  const [roomCapacity, setRoomCapacity] = useState(LOBBY_CAPACITY);
  const [race, setRace] = useState<RaceState>(INITIAL_RACE);
  const [bestTime, setBestTime] = useState<number | null>(() => loadBestTime(INITIAL_RACE.routeId));
  const [offscreenPlayers, setOffscreenPlayers] = useState<OffscreenPlayer[]>([]);
  const [recenterToken, setRecenterToken] = useState(0);
  const [mapAttempt, setMapAttempt] = useState(0);
  const [shareNotice, setShareNotice] = useState('');
  const [inviteFallbackUrl, setInviteFallbackUrl] = useState('');
  const [roomNotice, setRoomNotice] = useState('');
  const [checkpointFeedback, setCheckpointFeedback] = useState<CheckpointFeedback | null>(null);
  const [freeRoam, setFreeRoam] = useState<FreeRoamState | null>(null);
  const [freeRoamBest, setFreeRoamBest] = useState(loadFreeRoamBest);
  const [showFreeRoamOnboarding, setShowFreeRoamOnboarding] = useState(false);
  const [racePanelCollapseToken, setRacePanelCollapseToken] = useState(0);
  const [freeRoamPanelCollapseToken, setFreeRoamPanelCollapseToken] = useState(0);
  const [expandedExplorationPanel, setExpandedExplorationPanel] = useState<
    'race' | 'free-roam' | null
  >(null);

  const connection = useUiStore((state) => state.connection);
  const mapStatus = useUiStore((state) => state.mapStatus);
  const systemError = useUiStore((state) => state.systemError);
  const setConnection = useUiStore((state) => state.setConnection);
  const setMapStatus = useUiStore((state) => state.setMapStatus);
  const setSystemError = useUiStore((state) => state.setSystemError);
  const resetUi = useUiStore((state) => state.reset);
  const currentParticipant = race.participants.find((item) => item.playerId === selfId);
  const freeRoamVisible = Boolean(
    selfId
    && freeRoam?.enabled
    && !race.subscribedPlayerIds.includes(selfId),
  );
  const canDrive = Boolean(selfId)
    && connection === 'connected'
    && !(race.status === 'countdown' && currentParticipant?.status === 'ready');
  canDriveRef.current = canDrive;

  const queueMetric = useCallback((metric: ClientMetricInput) => {
    const key = clientMetricKey(metric);
    if (sentMetricsRef.current.has(key)) return;
    const payload: ClientMetric = metric.name === 'invite-shared'
      ? { name: metric.name, device: deviceKind() }
      : metric.name === 'session-depth'
        ? { name: metric.name, milestone: metric.milestone, device: deviceKind() }
        : { name: metric.name, bucket: metric.bucket, device: deviceKind() };
    const socket = socketRef.current;
    if (socket?.connected && selfIdRef.current && joinedRef.current) {
      socket.emit('client:metric', payload);
      sentMetricsRef.current.add(key);
      pendingMetricsRef.current.delete(key);
    } else {
      pendingMetricsRef.current.set(key, payload);
    }
  }, []);

  useEffect(() => {
    if (connection !== 'connected') return undefined;
    const milestones: Array<[SessionDepthMilestone, number]> = [
      ['2m', 2 * 60_000],
      ['5m', 5 * 60_000],
      ['10m', 10 * 60_000],
    ];
    let lastSampleAt = performance.now();
    const sampleActiveTime = () => {
      const now = performance.now();
      const elapsed = Math.min(Math.max(now - lastSampleAt, 0), 1_500);
      lastSampleAt = now;
      if (document.visibilityState !== 'visible') return;
      activeSessionMsRef.current += elapsed;
      milestones.forEach(([milestone, threshold]) => {
        if (activeSessionMsRef.current >= threshold) {
          queueMetric({ name: 'session-depth', milestone });
        }
      });
    };
    const resetSampleClock = () => {
      lastSampleAt = performance.now();
    };
    const intervalId = window.setInterval(sampleActiveTime, 1_000);
    document.addEventListener('visibilitychange', resetSampleClock);
    return () => {
      sampleActiveTime();
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', resetSampleClock);
    };
  }, [connection, queueMetric]);

  useEffect(() => {
    if (!showFreeRoamOnboarding) return undefined;
    const timeoutId = window.setTimeout(() => setShowFreeRoamOnboarding(false), 8_500);
    return () => window.clearTimeout(timeoutId);
  }, [showFreeRoamOnboarding]);

  useEffect(() => {
    if (freeRoamVisible && claimFreeRoamOnboarding()) {
      setShowFreeRoamOnboarding(true);
    }
  }, [freeRoamVisible]);

  const showCheckpointFeedback = useCallback((title: string, detail: string) => {
    if (feedbackTimerRef.current !== undefined) window.clearTimeout(feedbackTimerRef.current);
    setCheckpointFeedback({ id: Date.now(), title, detail });
    if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) navigator.vibrate?.(24);
    feedbackTimerRef.current = window.setTimeout(() => setCheckpointFeedback(null), 1_050);
  }, []);

  const handleRacePanelExpandedChange = useCallback((expanded: boolean) => {
    if (expanded) {
      setExpandedExplorationPanel('race');
      setFreeRoamPanelCollapseToken((token) => token + 1);
    } else {
      setExpandedExplorationPanel((current) => current === 'race' ? null : current);
    }
  }, []);

  const handleFreeRoamPanelExpandedChange = useCallback((expanded: boolean) => {
    if (expanded) {
      setExpandedExplorationPanel('free-roam');
      setRacePanelCollapseToken((token) => token + 1);
    } else {
      setExpandedExplorationPanel((current) => current === 'free-roam' ? null : current);
    }
  }, []);

  const sendSocialAction = useCallback((action: SocialAction) => {
    const socket = socketRef.current;
    const playerId = selfIdRef.current;
    if (!socket?.connected || !playerId || !joinedRef.current) return;
    const clientNow = performance.now();
    const lastSentAt = action.kind === 'horn' ? lastHornAtRef : lastQuickMessageAtRef;
    const cooldownMs = action.kind === 'horn' ? 1_200 : 2_500;
    if (clientNow - lastSentAt.current < cooldownMs) return;
    lastSentAt.current = clientNow;
    const serverNow = Date.now() + serverClockOffsetRef.current;
    socialSignalsRef.current.set(playerId, {
      signalId: `local-${serverNow}`,
      playerId,
      action,
      serverTime: serverNow,
      expiresAt: serverNow + (action.kind === 'horn' ? 1_200 : 2_400),
    });
    if (action.kind === 'horn') gameAudio.playHorn();
    socket.emit('social:action', action);
  }, []);

  useEffect(() => {
    resetUi();
    setMapStatus('loading');
    return () => resetUi();
  }, [resetUi, setMapStatus]);

  useEffect(() => bindKeyboard(keyboardInputRef), []);
  useEffect(() => bindSocialKeyboard(sendSocialAction), [sendSocialAction]);

  useEffect(() => {
    let frameId = 0;
    let previousTime = performance.now();
    const tick = (now: number) => {
      const deltaSeconds = (now - previousTime) / 1_000;
      previousTime = now;
      const merged = mergeDriveInputs({ keyboard: keyboardInputRef, touch: touchInputRef });
      const input = canDriveRef.current ? merged : idleDriveInput();
      const previousSpeed = localStateRef.current.speed;
      gameAudio.updateBrake(input.brake, previousSpeed);
      localStateRef.current = stepVehicle(localStateRef.current, input, deltaSeconds);
      const speedRatio = Math.min(
        Math.abs(localStateRef.current.speed) / MAX_PLAYER_SPEED_MPS,
        1,
      );
      const touchDirectionChange = input.desiredHeading === undefined
        ? 0
        : Math.abs(
            ((input.desiredHeading - localStateRef.current.heading + 540) % 360) - 180,
          );
      driveFeedbackRef.current = {
        speedRatio,
        skidding: speedRatio > 0.27
          && (input.brake || Math.abs(input.steering) > 0.72 || touchDirectionChange > 35),
      };
      gameAudio.updateEngine(localStateRef.current.speed);

      const isDriving = Math.abs(input.throttle) > 0.08 || Math.abs(input.steering) > 0.08 || input.brake;
      if (canDriveRef.current && isDriving && !firstDriveRecordedRef.current) {
        firstDriveRecordedRef.current = true;
        queueMetric({
          name: 'first-drive',
          bucket: metricBucket(performance.now() - metricStartedAtRef.current),
        });
      }

      const recording = ghostRecordingRef.current;
      const serverNow = Date.now() + serverClockOffsetRef.current;
      if (
        recording
        && serverNow >= recording.startsAt
        && serverNow - recording.lastSampleAt >= 200
        && recording.samples.length < MAX_GHOST_SAMPLES
      ) {
        const state = localStateRef.current;
        recording.samples.push({
          timeMs: serverNow - recording.startsAt,
          longitude: state.longitude,
          latitude: state.latitude,
          heading: state.heading,
        });
        recording.lastSampleAt = serverNow;
      }
      frameId = requestAnimationFrame(tick);
    };
    frameId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frameId);
  }, [queueMetric]);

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

    const joinWorld = (freshRoom = false) => {
      joinedRef.current = false;
      setConnection(selfIdRef.current ? 'reconnecting' : 'connecting');
      const desiredRoom = freshRoom ? undefined : activeRoomCodeRef.current;
      const session = freshRoom
        ? undefined
        : loadSession(desiredRoom) ?? loadSession();
      const request: WorldJoinRequest = {
        ...profile,
        roomCode: desiredRoom,
        resumeToken: session?.resumeToken
          ?? (!desiredRoom && !session ? loadLegacyResumeToken() : undefined),
      };
      lastJoinRoomRef.current = desiredRoom;
      socket.emit('world:join', request);
    };
    joinPublicRoomRef.current = () => {
      clearSession();
      activeRoomCodeRef.current = undefined;
      lastJoinRoomRef.current = undefined;
      setRoomCode('');
      setSystemError(null);
      setConnection('connecting');
      if (socket.connected) joinWorld(true);
      else socket.connect();
    };
    const onDisconnect = () => {
      joinedRef.current = false;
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
      joinedRef.current = true;
      selfIdRef.current = payload.selfId;
      serverFullRef.current = false;
      setSelfId(payload.selfId);
      localStateRef.current = stateFromJoined(payload);
      serverClockOffsetRef.current = payload.serverTime - Date.now();
      activeRoomCodeRef.current = payload.roomCode;
      setRoomCode(payload.roomCode);
      setRoomCapacity(payload.roomCapacity);
      onRoomResolved(payload.roomCode);
      replaceRoomCodeInUrl(payload.roomCode);
      saveSession(payload.resumeToken, payload.roomCode);
      if (claimDrivingModelNotice()) {
        setRoomNotice('Nuevo manejo: tus récords empiezan de nuevo');
        if (noticeTimerRef.current !== undefined) window.clearTimeout(noticeTimerRef.current);
        noticeTimerRef.current = window.setTimeout(() => setRoomNotice(''), 6_500);
      } else if (fallbackFromRoomRef.current) {
        setRoomNotice('Entraste a otro paseo público.');
        if (noticeTimerRef.current !== undefined) window.clearTimeout(noticeTimerRef.current);
        noticeTimerRef.current = window.setTimeout(() => setRoomNotice(''), 5_500);
      }
      fallbackFromRoomRef.current = null;
      playerBuffersRef.current.clear();
      payload.players.forEach((player) => {
        if (player.playerId === payload.selfId) return;
        const buffer: PlayerBuffer = { samples: [], lastSeenAt: performance.now() };
        pushSnapshot(buffer, player);
        playerBuffersRef.current.set(player.playerId, buffer);
      });
      const humanCount = payload.players.filter((player) => player.actorType === 'human').length;
      setOnlineCount(Math.max(humanCount, 1));
      setRace(payload.race);
      freeRoamRef.current = payload.freeRoam;
      setFreeRoam(payload.freeRoam);
      if (payload.freeRoam.self) {
        setFreeRoamBest(saveValidatedFreeRoamBest(payload.freeRoam.self.bestStreak));
      }
      setBestTime(loadBestTime(payload.race.routeId));
      ghostPlaybackRef.current = {
        routeId: payload.race.routeId,
        startsAt: null,
        active: false,
        ghost: loadRouteGhost(payload.race.routeId),
      };
      setConnection('connected');
      setSystemError(null);
      pendingMetricsRef.current.forEach((metric, key) => {
        if (sentMetricsRef.current.has(key)) return;
        socket.emit('client:metric', metric);
        sentMetricsRef.current.add(key);
      });
      pendingMetricsRef.current.clear();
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
      const humanCount = payload.players.filter((player) => player.actorType === 'human').length;
      setOnlineCount((current) => current === humanCount ? current : humanCount);
    };
    const onPlayerLeft = (playerId: string) => {
      playerBuffersRef.current.delete(playerId);
      socialSignalsRef.current.delete(playerId);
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
    const onSocialSignal: ServerToClientEvents['social:signal'] = (payload) => {
      socialSignalsRef.current.set(payload.playerId, payload);
      if (payload.action.kind === 'horn' && payload.playerId !== selfIdRef.current) {
        gameAudio.playHorn();
      }
    };
    const onFreeRoamDelta = (payload: FreeRoamDelta) => {
      setFreeRoam((current) => {
        if (!current) return current;
        const next = applyFreeRoamDelta(current, payload, selfIdRef.current);
        freeRoamRef.current = next;
        return next;
      });
    };
    const onFreeRoamAward = (payload: FreeRoamAward) => {
      setFreeRoam((current) => {
        if (!current) return current;
        const next = applyFreeRoamAward(current, payload);
        freeRoamRef.current = next;
        return next;
      });
      setFreeRoamBest(saveValidatedFreeRoamBest(payload.bestStreak));
      if (payload.milestone !== null) {
        gameAudio.playCheckpoint();
        showCheckpointFeedback(
          `RACHA ${payload.milestone}`,
          payload.milestone === 25 ? '¡La calle es tuya!' : 'Seguí encadenando chispas',
        );
      }
    };
    const onSystemError: ServerToClientEvents['system:error'] = (payload) => {
      if (payload.code === 'NOT_JOINED' && fallbackFromRoomRef.current) {
        joinedRef.current = false;
        setConnection('disconnected');
        return;
      }
      if (
        (payload.code === 'ROOM_NOT_FOUND' || payload.code === 'ROOM_FULL')
        && lastJoinRoomRef.current
      ) {
        if (errorTimeout !== undefined) {
          window.clearTimeout(errorTimeout);
          errorTimeout = undefined;
        }
        joinedRef.current = false;
        fallbackFromRoomRef.current = lastJoinRoomRef.current;
        if (!requestedRoomIsInviteRef.current) {
          joinPublicRoomRef.current();
          return;
        }
        setSystemError(payload);
        return;
      }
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

    socket.on('connect', () => joinWorld());
    socket.on('disconnect', onDisconnect);
    socket.on('connect_error', onConnectError);
    socket.io.on('reconnect_attempt', onReconnectAttempt);
    socket.on('world:joined', onJoined);
    socket.on('world:snapshot', onSnapshot);
    socket.on('player:left', onPlayerLeft);
    socket.on('player:correction', onCorrection);
    socket.on('race:state', setRace);
    socket.on('social:signal', onSocialSignal);
    socket.on('free-roam:delta', onFreeRoamDelta);
    socket.on('free-roam:award', onFreeRoamAward);
    socket.on('system:error', onSystemError);

    const networkInterval = window.setInterval(() => {
      if (!socket.connected || !selfIdRef.current || !joinedRef.current) return;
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
      joinedRef.current = false;
      playerBuffersRef.current.clear();
      socialSignalsRef.current.clear();
      freeRoamRef.current = null;
      joinPublicRoomRef.current = () => undefined;
    };
  }, [onRoomResolved, profile, setConnection, setSystemError, showCheckpointFeedback]);

  useEffect(() => {
    setBestTime(loadBestTime(race.routeId));
    const currentPlayback = ghostPlaybackRef.current;
    if (currentPlayback.routeId !== race.routeId) {
      ghostPlaybackRef.current = {
        routeId: race.routeId,
        startsAt: null,
        active: false,
        ghost: loadRouteGhost(race.routeId),
      };
      ghostRecordingRef.current = null;
    }
  }, [race.routeId]);

  useEffect(() => {
    if (race.status === 'results') {
      const controller = new AbortController();
      void fetch(`/data/${encodeURIComponent(race.nextRouteId)}.geojson`, {
        cache: 'force-cache',
        signal: controller.signal,
      }).catch(() => undefined);
      return () => controller.abort();
    }
    return undefined;
  }, [race.nextRouteId, race.status]);

  useEffect(() => {
    if (race.status === 'countdown' && previousRaceStatusRef.current !== 'countdown') {
      gameAudio.play('countdown');
    }
    const ownParticipant = race.participants.find((item) => item.playerId === selfId);
    const raceIdentity = `${race.routeId}:${race.raceId ?? race.roundNumber}`;
    const currentRacers = race.participants.filter((participant) => participant.status !== 'queued');
    const soloRace = currentRacers.length === 1;

    if (ownParticipant?.status === 'racing' && race.startsAt !== null) {
      if (ghostRecordingRef.current?.raceId !== raceIdentity) {
        ghostRecordingRef.current = {
          raceId: raceIdentity,
          routeId: race.routeId,
          startsAt: race.startsAt,
          lastSampleAt: race.startsAt - 200,
          samples: [],
        };
      }
      if (ghostPlaybackRef.current.routeId !== race.routeId) {
        ghostPlaybackRef.current = {
          routeId: race.routeId,
          startsAt: race.startsAt,
          active: soloRace,
          ghost: loadRouteGhost(race.routeId),
        };
      } else {
        ghostPlaybackRef.current.startsAt = race.startsAt;
        ghostPlaybackRef.current.active = soloRace;
      }
      if (
        previousSelfRaceStatusRef.current === 'racing'
        && ownParticipant.checkpoint > previousCheckpointRef.current
      ) {
        gameAudio.playCheckpoint();
        showCheckpointFeedback(
          `PUERTA ${Math.min(ownParticipant.checkpoint, race.gates.length)}`,
          `${Math.min(ownParticipant.checkpoint, race.gates.length)} de ${race.gates.length}`,
        );
      }
    } else {
      ghostPlaybackRef.current.active = false;
    }

    if (
      ownParticipant?.status === 'finished'
      && previousSelfRaceStatusRef.current !== 'finished'
      && ownParticipant.finishTimeMs !== undefined
    ) {
      gameAudio.play('finish');
      const previousBest = loadBestTime(race.routeId);
      const isNewBest = previousBest === null || ownParticipant.finishTimeMs < previousBest;
      const nextBest = saveBestTime(race.routeId, ownParticipant.finishTimeMs);
      setBestTime(nextBest);
      const recording = ghostRecordingRef.current;
      if (isNewBest && recording?.routeId === race.routeId) {
        const state = localStateRef.current;
        recording.samples.push({
          timeMs: ownParticipant.finishTimeMs,
          longitude: state.longitude,
          latitude: state.latitude,
          heading: state.heading,
        });
        if (recording.samples.length >= 2) {
          const ghost = saveRouteGhost(race.routeId, ownParticipant.finishTimeMs, recording.samples);
          ghostPlaybackRef.current.ghost = ghost;
        }
      }
      showCheckpointFeedback('META', isNewBest ? 'Nuevo mejor tiempo' : 'Sprint completado');
    }

    previousCheckpointRef.current = ownParticipant?.status === 'racing'
      ? ownParticipant.checkpoint
      : -1;
    previousSelfRaceStatusRef.current = ownParticipant?.status;
    previousRaceStatusRef.current = race.status;
  }, [race, selfId, showCheckpointFeedback]);

  useEffect(() => () => {
    if (feedbackTimerRef.current !== undefined) window.clearTimeout(feedbackTimerRef.current);
    if (noticeTimerRef.current !== undefined) window.clearTimeout(noticeTimerRef.current);
    if (shareTimerRef.current !== undefined) window.clearTimeout(shareTimerRef.current);
  }, []);

  const mapReady = useCallback(() => {
    setMapStatus('ready');
    queueMetric({ name: 'map-ready', bucket: metricBucket(performance.now() - metricStartedAtRef.current) });
  }, [queueMetric, setMapStatus]);
  const mapError = useCallback(() => setMapStatus('error'), [setMapStatus]);
  const updateOffscreen = useCallback((players: OffscreenPlayer[]) => setOffscreenPlayers(players), []);
  const recenter = useCallback(() => setRecenterToken((token) => token + 1), []);
  const shareInvite = useCallback(async () => {
    if (!roomCode) return;
    const url = roomInviteUrl(roomCode);
    const shareData = {
      title: 'Rodando SV',
      text: 'Entrá a rodar conmigo en Rodando SV.',
      url,
    };
    if (deviceKind() === 'mobile' && navigator.share) {
      try {
        await navigator.share(shareData);
        setShareNotice('Invitación lista');
        setInviteFallbackUrl('');
        queueMetric({ name: 'invite-shared' });
        if (shareTimerRef.current !== undefined) window.clearTimeout(shareTimerRef.current);
        shareTimerRef.current = window.setTimeout(() => setShareNotice(''), 2_800);
        return;
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') return;
      }
    }
    try {
      await copyInviteUrl(url);
      setShareNotice('Enlace copiado');
      setInviteFallbackUrl('');
      queueMetric({ name: 'invite-shared' });
      if (shareTimerRef.current !== undefined) window.clearTimeout(shareTimerRef.current);
      shareTimerRef.current = window.setTimeout(() => setShareNotice(''), 2_800);
    } catch {
      setShareNotice('Copiá el enlace para invitar');
      setInviteFallbackUrl(url);
    }
  }, [queueMetric, roomCode]);
  const leave = useCallback(() => {
    gameAudio.stop();
    onLeave();
  }, [onLeave]);

  return (
    <main
      className="game-screen"
      data-testid="game-screen"
      data-expanded-panel={expandedExplorationPanel ?? 'none'}
    >
      <MapScene
        key={mapAttempt}
        profile={profile}
        race={race}
        localStateRef={localStateRef}
        driveFeedbackRef={driveFeedbackRef}
        playerBuffersRef={playerBuffersRef}
        serverClockOffsetRef={serverClockOffsetRef}
        selfIdRef={selfIdRef}
        socialSignalsRef={socialSignalsRef}
        ghostPlaybackRef={ghostPlaybackRef}
        freeRoamRef={freeRoamRef}
        freeRoamVisible={freeRoamVisible}
        recenterToken={recenterToken}
        onReady={mapReady}
        onError={mapError}
        onOffscreenChange={updateOffscreen}
      />
      <GameHud
        stateRef={localStateRef}
        onlineCount={onlineCount}
        roomCapacity={roomCapacity}
        roomCode={roomCode}
        routeName={race.routeName}
        bestTime={bestTime}
        connected={connection === 'connected'}
        shareNotice={shareNotice}
        onInvite={() => void shareInvite()}
        onHorn={() => sendSocialAction({ kind: 'horn' })}
        onRecenter={recenter}
        onLeave={leave}
      />
      <FreeRoamHud
        freeRoam={freeRoam}
        selfId={selfId}
        storedBest={freeRoamBest}
        visible={freeRoamVisible}
        showOnboarding={showFreeRoamOnboarding}
        collapseToken={freeRoamPanelCollapseToken}
        onExpandedChange={handleFreeRoamPanelExpandedChange}
        onDismissOnboarding={() => setShowFreeRoamOnboarding(false)}
      />
      <RacePanel
        race={race}
        selfId={selfId}
        serverClockOffsetRef={serverClockOffsetRef}
        bestTime={loadBestTime(race.routeId)}
        collapseToken={racePanelCollapseToken}
        onExpandedChange={handleRacePanelExpandedChange}
        onJoin={() => socketRef.current?.emit('race:join')}
        onLeave={() => socketRef.current?.emit('race:leave')}
      />
      <OffscreenIndicators players={offscreenPlayers} />
      <MobileControls
        inputRef={touchInputRef}
        disabled={!canDrive}
        onRecenter={recenter}
        onSocialAction={sendSocialAction}
      />
      {checkpointFeedback && (
        <div key={checkpointFeedback.id} className="checkpoint-feedback" role="status">
          <strong>{checkpointFeedback.title}</strong>
          <span>{checkpointFeedback.detail}</span>
        </div>
      )}
      {roomNotice && <div className="room-notice" role="status">{roomNotice}</div>}
      {inviteFallbackUrl && (
        <div className="invite-fallback" role="dialog" aria-labelledby="invite-fallback-title">
          <label id="invite-fallback-title" htmlFor="invite-fallback-url">Copiá este enlace</label>
          <input
            id="invite-fallback-url"
            value={inviteFallbackUrl}
            readOnly
            onFocus={(event) => event.currentTarget.select()}
            onClick={(event) => event.currentTarget.select()}
          />
          <button type="button" onClick={() => setInviteFallbackUrl('')}>Listo</button>
        </div>
      )}
      <SystemOverlay
        connection={connection}
        mapStatus={mapStatus}
        systemError={systemError}
        onRetryMap={() => {
          setMapStatus('loading');
          setMapAttempt((attempt) => attempt + 1);
        }}
        onJoinPublicRoom={() => joinPublicRoomRef.current()}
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
