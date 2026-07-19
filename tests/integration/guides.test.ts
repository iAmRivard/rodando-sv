import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { io as connectSocket, type Socket } from 'socket.io-client';
import { createGuideRoute } from '../../server/guides.js';
import { createRealtimeServer, type RealtimeServer } from '../../server/app.js';
import type {
  ClientToServerEvents,
  RaceState,
  ServerToClientEvents,
  SocialSignal,
  WorldJoined,
  WorldJoinRequest,
  WorldSnapshot,
} from '../../shared/contracts.js';
import { moveCoordinate } from '../../shared/geo.js';
import { SPAWN_POINTS } from '../../shared/world.js';

type TestClient = Socket<ServerToClientEvents, ClientToServerEvents>;

const clients: TestClient[] = [];
const services: RealtimeServer[] = [];
const start = SPAWN_POINTS[0]!;
const routeEnd = moveCoordinate([start.longitude, start.latitude], 90, 1_400);
const guideRoute = createGuideRoute('sprint-centro-v1', 'Centro', [
  [start.longitude, start.latitude],
  routeEnd,
]);

afterEach(async () => {
  for (const client of clients.splice(0)) client.disconnect();
  for (const service of services.splice(0)) await service.close();
});

function timeout<T>(label: string, milliseconds = 2_500): Promise<T> {
  return new Promise((_, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`Timed out waiting for ${label}`)),
      milliseconds,
    );
    timer.unref();
  });
}

async function startGuidedServer(options: {
  maxPlayers?: number;
  lobbyCapacity?: number;
  guideLimit?: number;
  resumeTtlMs?: number;
} = {}): Promise<{ service: RealtimeServer; url: string }> {
  let roomIndex = 0;
  const roomCodes = ['ABCDEFGH', 'BCDEFGHJ', 'CDEFGHJK'];
  const service = createRealtimeServer({
    config: {
      maxPlayers: options.maxPlayers ?? 4,
      lobbyCapacity: options.lobbyCapacity ?? 4,
      snapshotHz: 30,
      resumeTtlMs: options.resumeTtlMs ?? 500,
      logLevel: 'silent',
      publicOrigin: null,
      worldId: 'san-salvador',
      guidesEnabled: true,
    },
    world: {
      guideRoutes: [guideRoute],
      guideAdjustmentIntervalMs: 0,
      guideMovementIntervalMs: 40,
      guideLimit: options.guideLimit,
      roomCodeFactory: () => roomCodes[roomIndex++] ?? 'DEFGHJKM',
      race: {
        timing: { countdownMs: 200, timeLimitMs: 1_000, resultsMs: 80 },
        gridLockLeadMs: 50,
      },
    },
  });
  services.push(service);
  const address = (await service.listen(0, '127.0.0.1')) as AddressInfo;
  return { service, url: `http://127.0.0.1:${address.port}` };
}

async function connect(url: string): Promise<TestClient> {
  const socket = connectSocket(url, {
    path: '/socket.io/',
    transports: ['websocket'],
    forceNew: true,
    reconnection: false,
  });
  clients.push(socket);
  await Promise.race([
    new Promise<void>((resolve, reject) => {
      socket.once('connect', () => resolve());
      socket.once('connect_error', reject);
    }),
    timeout<void>('socket connection'),
  ]);
  return socket;
}

function join(socket: TestClient, request: WorldJoinRequest): Promise<WorldJoined> {
  const joined = Promise.race([
    new Promise<WorldJoined>((resolve) => socket.once('world:joined', resolve)),
    timeout<WorldJoined>('world:joined'),
  ]);
  socket.emit('world:join', request);
  return joined;
}

function waitForSnapshot(
  socket: TestClient,
  predicate: (snapshot: WorldSnapshot) => boolean,
): Promise<WorldSnapshot> {
  return Promise.race([
    new Promise<WorldSnapshot>((resolve) => {
      const listener = (snapshot: WorldSnapshot): void => {
        if (!predicate(snapshot)) return;
        socket.off('world:snapshot', listener);
        resolve(snapshot);
      };
      socket.on('world:snapshot', listener);
    }),
    timeout<WorldSnapshot>('matching world snapshot'),
  ]);
}

function waitForRace(
  socket: TestClient,
  predicate: (state: RaceState) => boolean,
): Promise<RaceState> {
  return Promise.race([
    new Promise<RaceState>((resolve) => {
      const listener = (state: RaceState): void => {
        if (!predicate(state)) return;
        socket.off('race:state', listener);
        resolve(state);
      };
      socket.on('race:state', listener);
    }),
    timeout<RaceState>('matching race state'),
  ]);
}

function waitForMatchingSnapshots(
  first: TestClient,
  second: TestClient,
  predicate: (snapshot: WorldSnapshot) => boolean,
): Promise<[WorldSnapshot, WorldSnapshot]> {
  return Promise.race([
    new Promise<[WorldSnapshot, WorldSnapshot]>((resolve) => {
      const firstByTime = new Map<number, WorldSnapshot>();
      const secondByTime = new Map<number, WorldSnapshot>();
      const cleanup = (): void => {
        first.off('world:snapshot', onFirst);
        second.off('world:snapshot', onSecond);
      };
      const findMatch = (): void => {
        for (const [serverTime, firstSnapshot] of firstByTime) {
          const secondSnapshot = secondByTime.get(serverTime);
          if (!secondSnapshot) continue;
          cleanup();
          resolve([firstSnapshot, secondSnapshot]);
          return;
        }
      };
      const onFirst = (snapshot: WorldSnapshot): void => {
        if (!predicate(snapshot)) return;
        firstByTime.set(snapshot.serverTime, snapshot);
        findMatch();
      };
      const onSecond = (snapshot: WorldSnapshot): void => {
        if (!predicate(snapshot)) return;
        secondByTime.set(snapshot.serverTime, snapshot);
        findMatch();
      };
      first.on('world:snapshot', onFirst);
      second.on('world:snapshot', onSecond);
    }),
    timeout<[WorldSnapshot, WorldSnapshot]>('matching snapshots for both clients'),
  ]);
}

const profile = (nickname: string): WorldJoinRequest => ({
  nickname,
  body: 'torogoz',
  color: 'cielo',
});

describe('environmental guides realtime integration', () => {
  it('greets once, stays outside races and survives a short human reconnection', async () => {
    const { service, url } = await startGuidedServer({ resumeTtlMs: 1_000 });
    const socket = await connect(url);
    const signals: SocialSignal[] = [];
    socket.on('social:signal', (signal) => signals.push(signal));
    const joined = await join(socket, profile('Ana'));
    socket.emit('client:metric', {
      name: 'map-ready',
      bucket: '<1s',
      device: 'mobile',
    });

    const populated = await waitForSnapshot(
      socket,
      (snapshot) => snapshot.players.filter((player) => player.actorType === 'guide').length === 3,
    );
    expect(populated.players.filter((player) => player.actorType === 'human')).toHaveLength(1);
    expect(populated.players.filter((player) => player.actorType === 'guide')).toHaveLength(3);
    await new Promise<void>((resolve) => setTimeout(resolve, 40));
    expect(signals.filter((signal) => signal.playerId.startsWith('guide:'))).toHaveLength(1);
    expect(signals[0]?.action).toEqual({ kind: 'quick-message', messageId: 'hello' });

    const countdown = waitForRace(
      socket,
      (state) => state.status === 'countdown' && state.participants.length === 1,
    );
    socket.emit('race:join');
    const race = await countdown;
    expect(race.participants.map((participant) => participant.playerId)).toEqual([
      joined.selfId,
    ]);

    expect(service.world.getHealth()).toMatchObject({
      players: 1,
      guides: { enabled: true, active: 3, limit: 48 },
      metrics: {
        activity: { guideAdded: 3, guideRemoved: 0, guideGreetings: 1 },
      },
    });

    socket.disconnect();
    const resumedSocket = await connect(url);
    const resumedSignals: SocialSignal[] = [];
    resumedSocket.on('social:signal', (signal) => resumedSignals.push(signal));
    const resumed = await join(resumedSocket, {
      ...profile('Ana'),
      resumeToken: joined.resumeToken,
      roomCode: joined.roomCode,
    });
    expect(resumed).toMatchObject({ selfId: joined.selfId, resumed: true });
    await waitForSnapshot(
      resumedSocket,
      (snapshot) => snapshot.players.some((player) => player.actorType === 'guide'),
    );
    await new Promise<void>((resolve) => setTimeout(resolve, 120));
    expect(resumedSignals.filter((signal) => signal.playerId.startsWith('guide:'))).toHaveLength(0);
  });

  it('adjusts 3/2/1/0 while human capacity and race state remain authoritative', async () => {
    const { service, url } = await startGuidedServer();
    const sockets: TestClient[] = [];
    const joined: WorldJoined[] = [];

    for (let index = 0; index < 4; index += 1) {
      const socket = await connect(url);
      sockets.push(socket);
      joined.push(await join(socket, profile(`P${index + 1}`)));
      const expectedGuides = 3 - index;
      await waitForSnapshot(
        sockets[0]!,
        (snapshot) =>
          snapshot.players.filter((player) => player.actorType === 'human').length === index + 1 &&
          snapshot.players.filter((player) => player.actorType === 'guide').length === expectedGuides,
      );
    }

    const health = service.world.getHealth();
    expect(health.players).toBe(4);
    expect(health.guides).toMatchObject({ enabled: true, active: 0 });
    const fourthGuideSignals: SocialSignal[] = [];
    sockets[3]!.on('social:signal', (signal) => {
      if (signal.playerId.startsWith('guide:')) fourthGuideSignals.push(signal);
    });
    sockets[3]!.emit('client:metric', {
      name: 'map-ready',
      bucket: '<1s',
      device: 'mobile',
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 120));
    expect(fourthGuideSignals).toHaveLength(0);

    const countdown = waitForRace(
      sockets[0]!,
      (state) => state.status === 'countdown' && state.participants.length === 1,
    );
    sockets[0]!.emit('race:join');
    const race = await countdown;
    expect(race.participants[0]?.playerId).toBe(joined[0]!.selfId);
    expect(race.participants.every((participant) => !participant.playerId.startsWith('guide:')))
      .toBe(true);
  });

  it('shares identical guide state inside a room and preserves isolation under the global cap', async () => {
    const { service, url } = await startGuidedServer({
      maxPlayers: 3,
      lobbyCapacity: 2,
      guideLimit: 1,
    });
    const first = await connect(url);
    const firstJoined = await join(first, profile('Uno'));
    await waitForSnapshot(
      first,
      (snapshot) => snapshot.players.some((player) => player.actorType === 'guide'),
    );

    const second = await connect(url);
    const secondJoined = await join(second, profile('Dos'));
    expect(secondJoined.roomCode).toBe(firstJoined.roomCode);
    const [firstView, secondView] = await waitForMatchingSnapshots(
      first,
      second,
      (snapshot) => snapshot.players.some((player) => player.actorType === 'guide'),
    );
    const projectGuides = (snapshot: WorldSnapshot) => snapshot.players
      .filter((player) => player.actorType === 'guide')
      .map(({ playerId, longitude, latitude, heading }) => ({
        playerId,
        longitude,
        latitude,
        heading,
      }));
    expect(projectGuides(firstView)).toEqual(projectGuides(secondView));

    const third = await connect(url);
    const thirdJoined = await join(third, profile('Tres'));
    expect(thirdJoined.roomCode).not.toBe(firstJoined.roomCode);
    const isolated = await waitForSnapshot(
      third,
      (snapshot) => snapshot.players.some((player) => player.playerId === thirdJoined.selfId),
    );
    expect(isolated.players.filter((player) => player.actorType === 'human')).toHaveLength(1);
    expect(isolated.players.some((player) => player.playerId === firstJoined.selfId)).toBe(false);
    expect(isolated.players.some((player) => player.playerId === secondJoined.selfId)).toBe(false);
    expect(isolated.players.filter((player) => player.actorType === 'guide')).toHaveLength(0);
    expect(service.world.getHealth()).toMatchObject({
      players: 3,
      rooms: 2,
      guides: { active: 1, limit: 1 },
    });
  });

  it('reserves scarce guide slots for the oldest occupied room', async () => {
    const { service, url } = await startGuidedServer({
      maxPlayers: 2,
      lobbyCapacity: 1,
      guideLimit: 2,
    });
    const first = await connect(url);
    const firstJoined = await join(first, profile('Antiguo'));
    await waitForSnapshot(
      first,
      (snapshot) => snapshot.players.filter((player) => player.actorType === 'guide').length === 2,
    );

    const second = await connect(url);
    const secondJoined = await join(second, profile('Nuevo'));
    expect(secondJoined.roomCode).not.toBe(firstJoined.roomCode);
    const secondView = await waitForSnapshot(
      second,
      (snapshot) => snapshot.players.some((player) => player.playerId === secondJoined.selfId),
    );
    expect(secondView.players.filter((player) => player.actorType === 'guide')).toHaveLength(0);
    const firstView = await waitForSnapshot(
      first,
      (snapshot) => snapshot.players.filter((player) => player.actorType === 'guide').length === 2,
    );
    expect(firstView.players.filter((player) => player.actorType === 'guide')).toHaveLength(2);
    expect(service.world.getHealth().guides).toMatchObject({ active: 2, limit: 2 });
  });
});
