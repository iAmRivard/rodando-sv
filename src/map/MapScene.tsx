import { useEffect, useRef, type MutableRefObject } from 'react';
import type {
  GeoJSONSource,
  Map as MapLibreMap,
  Marker as MapLibreMarker,
} from 'maplibre-gl';
import type {
  FreeRoamAuraTier,
  FreeRoamState,
  JoinProfile,
  RaceGate,
  RaceState,
  SocialSignal,
} from '../../shared/contracts';
import { distanceMeters, moveCoordinate } from '../../shared/geo';
import { MAP_BOUNDS, MAX_PLAYER_SPEED_MPS } from '../../shared/world';
import type { GhostPlayback } from '../game/ghost';
import { sampleRouteGhost } from '../game/ghost';
import type { PlayerBuffer } from '../game/interpolation';
import { samplePlayer } from '../game/interpolation';
import type { VehicleState } from '../game/movement';
import { socialActionLabel } from '../game/social';
import { warmMapEngine } from './preload';

export interface OffscreenPlayer {
  playerId: string;
  nickname: string;
  distance: number;
  x: number;
  y: number;
  angle: number;
}

export interface DriveFeedback {
  skidding: boolean;
  speedRatio: number;
}

interface MapSceneProps {
  profile: JoinProfile;
  race: RaceState;
  localStateRef: MutableRefObject<VehicleState>;
  driveFeedbackRef: MutableRefObject<DriveFeedback>;
  playerBuffersRef: MutableRefObject<Map<string, PlayerBuffer>>;
  serverClockOffsetRef: MutableRefObject<number>;
  selfIdRef: MutableRefObject<string | null>;
  socialSignalsRef: MutableRefObject<Map<string, SocialSignal>>;
  ghostPlaybackRef: MutableRefObject<GhostPlayback>;
  freeRoamRef: MutableRefObject<FreeRoamState | null>;
  freeRoamVisible: boolean;
  recenterToken: number;
  onReady: () => void;
  onError: () => void;
  onOffscreenChange: (players: OffscreenPlayer[]) => void;
}

interface RenderedMarker {
  marker: MapLibreMarker;
  root: HTMLDivElement;
  car: HTMLDivElement;
  bubble: HTMLSpanElement;
  signalId: string | null;
  auraTier?: FreeRoamAuraTier;
}

type MarkerKind = 'local' | 'remote' | 'guide' | 'ghost';

let protocolReady = false;

function createCarElement(profile: Pick<JoinProfile, 'body' | 'color'>): HTMLDivElement {
  const car = document.createElement('div');
  car.className = `car-visual car-visual--compact car-visual--${profile.body} color-${profile.color}`;
  const cabin = document.createElement('span');
  cabin.className = 'car-visual__cabin';
  const stripe = document.createElement('span');
  stripe.className = 'car-visual__stripe';
  const leftLight = document.createElement('span');
  leftLight.className = 'car-visual__light car-visual__light--left';
  const rightLight = document.createElement('span');
  rightLight.className = 'car-visual__light car-visual__light--right';
  const skid = document.createElement('span');
  skid.className = 'car-visual__skid';
  car.append(cabin, stripe, leftLight, rightLight, skid);
  return car;
}

function createMarkerElement(
  profile: Pick<JoinProfile, 'body' | 'color'>,
  nickname: string,
  kind: MarkerKind,
): Omit<RenderedMarker, 'marker'> {
  const root = document.createElement('div');
  root.className = `player-marker player-marker--${kind}`;
  root.setAttribute('role', 'img');
  root.setAttribute(
    'aria-label',
    kind === 'local'
      ? `Tu carro, ${nickname}`
      : kind === 'ghost'
        ? 'Tu mejor recorrido'
        : kind === 'guide'
          ? `Guía ${nickname}`
          : `Jugador ${nickname}`,
  );
  if (kind === 'remote' || kind === 'guide') root.dataset.remotePlayer = 'true';
  root.dataset.actorType = kind === 'guide' ? 'guide' : 'human';

  const label = document.createElement('span');
  label.className = 'player-marker__label';
  if (kind === 'guide') {
    const name = document.createElement('span');
    name.className = 'player-marker__label-name';
    name.textContent = nickname;
    const badge = document.createElement('span');
    badge.className = 'player-marker__guide-badge';
    badge.textContent = 'GUÍA';
    badge.setAttribute('aria-hidden', 'true');
    label.append(name, badge);
  } else {
    label.textContent = kind === 'local' ? 'VOS' : kind === 'ghost' ? 'TU MEJOR' : nickname;
  }
  const car = createCarElement(profile);
  car.classList.add('player-marker__car');
  const bubble = document.createElement('span');
  bubble.className = 'player-marker__bubble';
  bubble.hidden = true;
  root.append(label, car, bubble);
  return { root, car, bubble, signalId: null };
}

function gatesGeoJson(gates: RaceGate[]) {
  return {
    type: 'FeatureCollection' as const,
    features: gates.map((gate) => ({
      type: 'Feature' as const,
      properties: {
        gate: gate.index,
        kind: gate.index === 0 ? 'start' : gate.index === gates.length - 1 ? 'finish' : 'gate',
      },
      geometry: { type: 'Point' as const, coordinates: gate.center },
    })),
  };
}

function pickupsGeoJson(state: FreeRoamState | null) {
  return {
    type: 'FeatureCollection' as const,
    features: (state?.enabled ? state.pickups : []).map((pickup) => ({
      type: 'Feature' as const,
      properties: {
        id: pickup.pickupId,
        kind: pickup.kind,
        value: pickup.value,
      },
      geometry: {
        type: 'Point' as const,
        coordinates: [pickup.longitude, pickup.latitude],
      },
    })),
  };
}

function setAuraTier(marker: RenderedMarker, tier: FreeRoamAuraTier): void {
  if (marker.auraTier === tier) return;
  marker.auraTier = tier;
  marker.root.classList.toggle('has-streak-aura', tier > 0);
  marker.root.dataset.auraTier = String(tier);
}

function updateBubble(rendered: RenderedMarker, signal: SocialSignal | undefined, serverNow: number): void {
  if (!signal || signal.expiresAt <= serverNow) {
    rendered.bubble.hidden = true;
    rendered.signalId = null;
    return;
  }
  if (rendered.signalId !== signal.signalId) {
    rendered.signalId = signal.signalId;
    rendered.bubble.textContent = socialActionLabel(signal.action);
  }
  rendered.bubble.hidden = false;
}

export function MapScene({
  profile,
  race,
  localStateRef,
  driveFeedbackRef,
  playerBuffersRef,
  serverClockOffsetRef,
  selfIdRef,
  socialSignalsRef,
  ghostPlaybackRef,
  freeRoamRef,
  freeRoamVisible,
  recenterToken,
  onReady,
  onError,
  onOffscreenChange,
}: MapSceneProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const followingRef = useRef(true);
  const cameraCenterRef = useRef<[number, number]>([
    localStateRef.current.longitude,
    localStateRef.current.latitude,
  ]);
  const raceRef = useRef(race);
  raceRef.current = race;
  const freeRoamVisibleRef = useRef(freeRoamVisible);
  freeRoamVisibleRef.current = freeRoamVisible;

  useEffect(() => {
    followingRef.current = true;
    const map = mapRef.current;
    const current = localStateRef.current;
    cameraCenterRef.current = [current.longitude, current.latitude];
    if (!map) return;
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reducedMotion) {
      map.jumpTo({ center: [current.longitude, current.latitude] });
    } else {
      map.easeTo({ center: [current.longitude, current.latitude], duration: 280 });
    }
  }, [recenterToken, localStateRef]);

  useEffect(() => {
    let disposed = false;
    let frameId = 0;
    let map: MapLibreMap | null = null;
    let loaded = false;
    let localMarker: RenderedMarker | null = null;
    let ghostMarker: RenderedMarker | null = null;
    let appliedRouteId = '';
    let appliedFreeRoamState: FreeRoamState | null = null;
    let pickupsVisible = false;
    let auraByPlayer = new Map<string, FreeRoamAuraTier>();
    let lastCameraAt = 0;
    let lastOffscreenAt = 0;
    cameraCenterRef.current = [
      localStateRef.current.longitude,
      localStateRef.current.latitude,
    ];
    const remoteMarkers = new Map<string, RenderedMarker>();
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const syncRoute = () => {
      if (!map || !loaded) return;
      const currentRace = raceRef.current;
      if (appliedRouteId === currentRace.routeId) return;
      const routeSource = map.getSource('sprint-route') as GeoJSONSource | undefined;
      const gateSource = map.getSource('sprint-gates') as GeoJSONSource | undefined;
      routeSource?.setData(`/data/${encodeURIComponent(currentRace.routeId)}.geojson`);
      gateSource?.setData(gatesGeoJson(currentRace.gates));
      appliedRouteId = currentRace.routeId;
    };

    const syncFreeRoam = () => {
      if (!map || !loaded) return;
      const state = freeRoamRef.current;
      const visible = Boolean(state?.enabled && freeRoamVisibleRef.current);
      const source = map.getSource('free-roam-pickups') as GeoJSONSource | undefined;
      if (state !== appliedFreeRoamState) {
        source?.setData(pickupsGeoJson(state));
        auraByPlayer = new Map(
          (state?.standings ?? []).map((standing) => [standing.playerId, standing.auraTier]),
        );
        appliedFreeRoamState = state;
      }
      if (visible !== pickupsVisible) {
        const visibility = visible ? 'visible' : 'none';
        map.setLayoutProperty('free-roam-pickups-common', 'visibility', visibility);
        map.setLayoutProperty('free-roam-pickups-rare', 'visibility', visibility);
        pickupsVisible = visible;
      }
      if (containerRef.current) {
        containerRef.current.dataset.freeRoamVisible = String(visible);
        containerRef.current.dataset.freeRoamPickupCount = String(visible ? state?.pickups.length ?? 0 : 0);
      }
    };

    const createMap = async () => {
      try {
        const { maplibregl, Protocol } = await warmMapEngine();
        if (disposed || !containerRef.current) return;

        if (!protocolReady) {
          const protocol = new Protocol();
          maplibregl.addProtocol('pmtiles', protocol.tile);
          protocolReady = true;
        }

        const current = localStateRef.current;
        map = new maplibregl.Map({
          container: containerRef.current,
          style: '/map-assets/styles/el-salvador.json',
          center: [current.longitude, current.latitude],
          zoom: 16.25,
          bearing: 0,
          pitch: 0,
          minZoom: 7,
          maxZoom: 18,
          maxBounds: MAP_BOUNDS,
          maxPitch: 0,
          dragRotate: false,
          pitchWithRotate: false,
          attributionControl: false,
          renderWorldCopies: false,
          fadeDuration: 0,
        });
        mapRef.current = map;
        map.touchZoomRotate.disableRotation();
        map.on('dragstart', () => {
          followingRef.current = false;
        });
        map.on('load', () => {
          if (!map || disposed) return;
          loaded = true;
          const currentRace = raceRef.current;
          map.setPitch(0);
          map.setBearing(0);
          map.addSource('sprint-route', {
            type: 'geojson',
            data: `/data/${encodeURIComponent(currentRace.routeId)}.geojson`,
          });
          map.addLayer({
            id: 'sprint-route-shadow',
            type: 'line',
            source: 'sprint-route',
            layout: { 'line-cap': 'round', 'line-join': 'round' },
            paint: { 'line-color': '#102928', 'line-width': 8, 'line-opacity': 0.72 },
          });
          map.addLayer({
            id: 'sprint-route-line',
            type: 'line',
            source: 'sprint-route',
            layout: { 'line-cap': 'round', 'line-join': 'round' },
            paint: { 'line-color': '#11bfd2', 'line-width': 3, 'line-opacity': 0.82 },
          });
          map.addSource('sprint-gates', { type: 'geojson', data: gatesGeoJson(currentRace.gates) });
          map.addLayer({
            id: 'sprint-gates',
            type: 'circle',
            source: 'sprint-gates',
            paint: {
              'circle-radius': ['match', ['get', 'kind'], 'start', 11, 'finish', 9, 7],
              'circle-color': '#162522',
              'circle-stroke-color': '#11bfd2',
              'circle-stroke-width': 2.5,
              'circle-opacity': 0.78,
            },
          });
          const freeRoamState = freeRoamRef.current;
          pickupsVisible = Boolean(freeRoamState?.enabled && freeRoamVisibleRef.current);
          map.addSource('free-roam-pickups', {
            type: 'geojson',
            data: pickupsGeoJson(freeRoamState),
          });
          map.addLayer({
            id: 'free-roam-pickups-common',
            type: 'circle',
            source: 'free-roam-pickups',
            filter: ['==', ['get', 'kind'], 'common'],
            layout: { visibility: pickupsVisible ? 'visible' : 'none' },
            paint: {
              'circle-radius': 6,
              'circle-color': '#70f2e2',
              'circle-stroke-color': '#0c2422',
              'circle-stroke-width': 2,
              'circle-opacity': 0.94,
              'circle-blur': 0.08,
            },
          });
          map.addLayer({
            id: 'free-roam-pickups-rare',
            type: 'circle',
            source: 'free-roam-pickups',
            filter: ['==', ['get', 'kind'], 'rare'],
            layout: { visibility: pickupsVisible ? 'visible' : 'none' },
            paint: {
              'circle-radius': 8,
              'circle-color': '#f7c95c',
              'circle-stroke-color': '#3a2b0a',
              'circle-stroke-width': 2.5,
              'circle-opacity': 0.98,
              'circle-blur': 0.05,
            },
          });
          appliedFreeRoamState = freeRoamState;
          auraByPlayer = new Map(
            (freeRoamState?.standings ?? [])
              .map((standing) => [standing.playerId, standing.auraTier]),
          );
          if (containerRef.current) {
            containerRef.current.dataset.freeRoamVisible = String(pickupsVisible);
            containerRef.current.dataset.freeRoamPickupCount = String(
              pickupsVisible ? freeRoamState?.pickups.length ?? 0 : 0,
            );
          }
          appliedRouteId = currentRace.routeId;

          const localElement = createMarkerElement(profile, profile.nickname, 'local');
          localMarker = {
            ...localElement,
            marker: new maplibregl.Marker({ element: localElement.root, anchor: 'center' })
              .setLngLat([current.longitude, current.latitude])
              .addTo(map),
          };
          onReady();
        });
        map.on('error', () => {
          if (!loaded && !disposed) onError();
        });

        const render = (now: number) => {
          if (disposed || !map) return;
          const local = localStateRef.current;
          const feedback = driveFeedbackRef.current;
          const serverNow = Date.now() + serverClockOffsetRef.current;
          syncRoute();
          syncFreeRoam();
          const freeRoamState = freeRoamRef.current;
          const showFreeRoam = Boolean(freeRoamState?.enabled && freeRoamVisibleRef.current);

          if (localMarker) {
            localMarker.marker.setLngLat([local.longitude, local.latitude]);
            localMarker.root.dataset.longitude = String(local.longitude);
            localMarker.root.dataset.latitude = String(local.latitude);
            localMarker.root.dataset.heading = String(local.heading);
            const scale = reducedMotion
              ? 1
              : 1 + Math.min(Math.abs(local.speed) / MAX_PLAYER_SPEED_MPS, 1) * 0.06;
            localMarker.car.style.transform = `rotate(${local.heading}deg) scale(${scale})`;
            localMarker.car.classList.toggle('is-skidding', feedback.skidding && !reducedMotion);
            localMarker.car.style.filter = feedback.speedRatio > 0.65 && !reducedMotion
              ? 'drop-shadow(0 0 7px rgb(17 191 210 / 42%))'
              : '';
            const selfId = selfIdRef.current;
            setAuraTier(localMarker, showFreeRoam ? freeRoamState?.self?.auraTier ?? 0 : 0);
            updateBubble(localMarker, selfId ? socialSignalsRef.current.get(selfId) : undefined, serverNow);
          }

          const playback = ghostPlaybackRef.current;
          const ghostSample = playback.active && playback.startsAt !== null && playback.ghost
            ? sampleRouteGhost(playback.ghost, serverNow - playback.startsAt)
            : null;
          if (ghostSample) {
            if (!ghostMarker) {
              const element = createMarkerElement(profile, profile.nickname, 'ghost');
              ghostMarker = {
                ...element,
                marker: new maplibregl.Marker({ element: element.root, anchor: 'center' })
                  .setLngLat([ghostSample.longitude, ghostSample.latitude])
                  .addTo(map),
              };
            }
            ghostMarker.root.hidden = false;
            ghostMarker.marker.setLngLat([ghostSample.longitude, ghostSample.latitude]);
            ghostMarker.car.style.transform = `rotate(${ghostSample.heading}deg)`;
          } else if (ghostMarker) {
            ghostMarker.root.hidden = true;
          }

          if (loaded && followingRef.current && now - lastCameraAt >= 33) {
            const lookaheadMeters = reducedMotion
              ? 0
              : Math.min(Math.max(local.speed, 0) / MAX_PLAYER_SPEED_MPS, 1) * 32;
            const target = moveCoordinate(
              [local.longitude, local.latitude],
              local.travelHeading ?? local.heading,
              lookaheadMeters,
            );
            if (reducedMotion) {
              cameraCenterRef.current = target;
            } else {
              const previousCenter = cameraCenterRef.current;
              cameraCenterRef.current = [
                previousCenter[0] + (target[0] - previousCenter[0]) * 0.24,
                previousCenter[1] + (target[1] - previousCenter[1]) * 0.24,
              ];
            }
            map.jumpTo({ center: cameraCenterRef.current, pitch: 0, bearing: 0 });
            lastCameraAt = now;
          }

          const targetServerTime = serverNow - 120;
          const activeIds = new Set<string>();
          const sampled: NonNullable<ReturnType<typeof samplePlayer>>[] = [];
          playerBuffersRef.current.forEach((buffer, playerId) => {
            const player = samplePlayer(buffer, targetServerTime);
            if (!player) return;
            activeIds.add(playerId);
            sampled.push(player);
            let rendered = remoteMarkers.get(playerId);
            if (!rendered) {
              const element = createMarkerElement(
                player,
                player.nickname,
                player.actorType === 'guide' ? 'guide' : 'remote',
              );
              rendered = {
                ...element,
                marker: new maplibregl.Marker({ element: element.root, anchor: 'center' })
                  .setLngLat([player.longitude, player.latitude])
                  .addTo(map!),
              };
              remoteMarkers.set(playerId, rendered);
            }
            rendered.marker.setLngLat([player.longitude, player.latitude]);
            rendered.car.style.transform = `rotate(${player.heading}deg)`;
            setAuraTier(rendered, showFreeRoam ? auraByPlayer.get(playerId) ?? 0 : 0);
            updateBubble(rendered, socialSignalsRef.current.get(playerId), serverNow);
          });

          remoteMarkers.forEach((rendered, playerId) => {
            if (activeIds.has(playerId)) return;
            rendered.marker.remove();
            remoteMarkers.delete(playerId);
          });

          if (loaded && now - lastOffscreenAt >= 250) {
            const canvas = map.getCanvas();
            const width = canvas.clientWidth;
            const height = canvas.clientHeight;
            const centerX = width / 2;
            const centerY = height / 2;
            const marginX = Math.min(76, width * 0.2);
            const marginY = Math.min(96, height * 0.22);
            const indicators = sampled
              .filter((player) => player.actorType === 'human')
              .filter((player) => !map!.getBounds().contains([player.longitude, player.latitude]))
              .map((player) => {
                const point = map!.project([player.longitude, player.latitude]);
                const dx = point.x - centerX;
                const dy = point.y - centerY;
                const limitX = Math.max(centerX - marginX, 1);
                const limitY = Math.max(centerY - marginY, 1);
                const scale = Math.min(
                  Math.abs(dx) < 0.01 ? Number.POSITIVE_INFINITY : limitX / Math.abs(dx),
                  Math.abs(dy) < 0.01 ? Number.POSITIVE_INFINITY : limitY / Math.abs(dy),
                );
                const normalizedScale = Number.isFinite(scale) ? scale : 0;
                return {
                  playerId: player.playerId,
                  nickname: player.nickname,
                  distance: distanceMeters(
                    [local.longitude, local.latitude],
                    [player.longitude, player.latitude],
                  ),
                  x: centerX + dx * normalizedScale,
                  y: centerY + dy * normalizedScale,
                  angle: (Math.atan2(dy, dx) * 180) / Math.PI + 90,
                };
              })
              .sort((a, b) => a.distance - b.distance)
              .slice(0, 3);
            onOffscreenChange(indicators);
            lastOffscreenAt = now;
          }

          frameId = requestAnimationFrame(render);
        };
        frameId = requestAnimationFrame(render);
      } catch {
        if (!disposed) onError();
      }
    };

    void createMap();
    return () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      onOffscreenChange([]);
      localMarker?.marker.remove();
      ghostMarker?.marker.remove();
      remoteMarkers.forEach(({ marker }) => marker.remove());
      map?.remove();
      mapRef.current = null;
    };
  }, [
    driveFeedbackRef,
    ghostPlaybackRef,
    freeRoamRef,
    localStateRef,
    onError,
    onOffscreenChange,
    onReady,
    playerBuffersRef,
    profile,
    selfIdRef,
    serverClockOffsetRef,
    socialSignalsRef,
  ]);

  return (
    <div
      ref={containerRef}
      className="map-container"
      data-testid="map-container"
      data-free-roam-visible={Boolean(freeRoamRef.current?.enabled && freeRoamVisible)}
      data-free-roam-pickup-count={
        freeRoamRef.current?.enabled && freeRoamVisible
          ? freeRoamRef.current.pickups.length
          : 0
      }
      role="application"
      aria-label="Mapa jugable de El Salvador"
    />
  );
}
