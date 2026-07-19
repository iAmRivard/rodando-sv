import { useEffect, useRef, type MutableRefObject } from 'react';
import type {
  GeoJSONSourceSpecification,
  Map as MapLibreMap,
  Marker as MapLibreMarker,
} from 'maplibre-gl';
import type { JoinProfile } from '../../shared/contracts';
import { MAP_BOUNDS, RACE_GATES } from '../../shared/world';
import { distanceMeters } from '../../shared/geo';
import type { PlayerBuffer } from '../game/interpolation';
import { samplePlayer } from '../game/interpolation';
import type { VehicleState } from '../game/movement';
import { warmMapEngine } from './preload';

export interface OffscreenPlayer {
  playerId: string;
  nickname: string;
  distance: number;
  x: number;
  y: number;
  angle: number;
}

interface MapSceneProps {
  profile: JoinProfile;
  localStateRef: MutableRefObject<VehicleState>;
  playerBuffersRef: MutableRefObject<Map<string, PlayerBuffer>>;
  serverClockOffsetRef: MutableRefObject<number>;
  recenterToken: number;
  onReady: () => void;
  onError: () => void;
  onOffscreenChange: (players: OffscreenPlayer[]) => void;
}

interface RenderedMarker {
  marker: MapLibreMarker;
  root: HTMLDivElement;
  car: HTMLDivElement;
}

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
  car.append(cabin, stripe, leftLight, rightLight);
  return car;
}

function createMarkerElement(
  profile: Pick<JoinProfile, 'body' | 'color'>,
  nickname: string,
  local: boolean,
): { root: HTMLDivElement; car: HTMLDivElement } {
  const root = document.createElement('div');
  root.className = `player-marker${local ? ' player-marker--local' : ''}`;
  root.setAttribute('role', 'img');
  root.setAttribute('aria-label', local ? `Tu carro, ${nickname}` : `Jugador ${nickname}`);
  if (!local) root.dataset.remotePlayer = 'true';

  const label = document.createElement('span');
  label.className = 'player-marker__label';
  label.textContent = local ? 'VOS' : nickname;
  const car = createCarElement(profile);
  car.classList.add('player-marker__car');
  root.append(label, car);
  return { root, car };
}

function gatesGeoJson(): GeoJSONSourceSpecification {
  return {
    type: 'geojson',
    data: {
      type: 'FeatureCollection',
      features: RACE_GATES.map((gate) => ({
        type: 'Feature',
        properties: { gate: gate.index, kind: gate.index === 0 ? 'start' : gate.index === 5 ? 'finish' : 'gate' },
        geometry: { type: 'Point', coordinates: gate.center },
      })),
    },
  };
}

export function MapScene({
  profile,
  localStateRef,
  playerBuffersRef,
  serverClockOffsetRef,
  recenterToken,
  onReady,
  onError,
  onOffscreenChange,
}: MapSceneProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const followingRef = useRef(true);

  useEffect(() => {
    followingRef.current = true;
    const map = mapRef.current;
    const current = localStateRef.current;
    if (map) map.easeTo({ center: [current.longitude, current.latitude], duration: 280 });
  }, [recenterToken, localStateRef]);

  useEffect(() => {
    let disposed = false;
    let frameId = 0;
    let map: MapLibreMap | null = null;
    let loaded = false;
    let localMarker: RenderedMarker | null = null;
    let lastCameraAt = 0;
    let lastOffscreenAt = 0;
    const remoteMarkers = new Map<string, RenderedMarker>();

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
          zoom: 15.6,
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
          map.setPitch(0);
          map.setBearing(0);
          map.addSource('sprint-route', {
            type: 'geojson',
            data: '/data/sprint-centro-v1.geojson',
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
          map.addSource('sprint-gates', gatesGeoJson());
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

          const localElement = createMarkerElement(profile, profile.nickname, true);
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
          if (localMarker) {
            localMarker.marker.setLngLat([local.longitude, local.latitude]);
            localMarker.car.style.transform = `rotate(${local.heading}deg)`;
          }

          if (loaded && followingRef.current && now - lastCameraAt >= 33) {
            map.jumpTo({ center: [local.longitude, local.latitude], pitch: 0, bearing: 0 });
            lastCameraAt = now;
          }

          const targetServerTime = Date.now() + serverClockOffsetRef.current - 120;
          const activeIds = new Set<string>();
          const sampled: Array<ReturnType<typeof samplePlayer>> = [];
          playerBuffersRef.current.forEach((buffer, playerId) => {
            const player = samplePlayer(buffer, targetServerTime);
            if (!player) return;
            activeIds.add(playerId);
            sampled.push(player);
            let rendered = remoteMarkers.get(playerId);
            if (!rendered) {
              const element = createMarkerElement(player, player.nickname, false);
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
              .filter((player): player is NonNullable<typeof player> => Boolean(player))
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
      remoteMarkers.forEach(({ marker }) => marker.remove());
      map?.remove();
      mapRef.current = null;
    };
  }, [
    localStateRef,
    onError,
    onOffscreenChange,
    onReady,
    playerBuffersRef,
    profile,
    serverClockOffsetRef,
  ]);

  return (
    <div
      ref={containerRef}
      className="map-container"
      data-testid="map-container"
      role="application"
      aria-label="Mapa jugable de El Salvador"
    />
  );
}
