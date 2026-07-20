import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { io as connectSocket, type Socket } from 'socket.io-client';
import { createRealtimeServer, type RealtimeServer } from '../../server/app.js';
import type {
  ClientToServerEvents,
  FreeRoamAward,
  FreeRoamDelta,
  RaceState,
  ServerToClientEvents,
  WorldJoined,
  WorldJoinRequest,
} from '../../shared/contracts.js';

type TestClient = Socket<ServerToClientEvents, ClientToServerEvents>;

interface TestClock {
  now: number;
}

const clients: TestClient[] = [];
const services: RealtimeServer[] = [];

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

async function waitForCondition(
  label: string,
  predicate: () => boolean,
  milliseconds = 2_500,
): Promise<void> {
  const deadline = Date.now() + milliseconds;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function waitForDelta(
  socket: TestClient,
  predicate: (delta: FreeRoamDelta) => boolean,
): Promise<FreeRoamDelta> {
  return Promise.race([
    new Promise<FreeRoamDelta>((resolve) => {
      const listener = (delta: FreeRoamDelta): void => {
        if (!predicate(delta)) return;
        socket.off('free-roam:delta', listener);
        resolve(delta);
      };
      socket.on('free-roam:delta', listener);
    }),
    timeout<FreeRoamDelta>('matching free-roam delta'),
  ]);
}

function waitForAward(socket: TestClient): Promise<FreeRoamAward> {
  return Promise.race([
    new Promise<FreeRoamAward>((resolve) => socket.once('free-roam:award', resolve)),
    timeout<FreeRoamAward>('free-roam award'),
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

function profile(nickname: string, roomCode?: string, resumeToken?: string): WorldJoinRequest {
  return {
    nickname,
    body: 'torogoz',
    color: 'cielo',
    roomCode,
    resumeToken,
  };
}

async function startServer(options: {
  enabled?: boolean;
  maxPlayers?: number;
  lobbyCapacity?: number;
  captureRadiusMeters?: number;
  refillIntervalMs?: number;
  resumeTtlMs?: number;
} = {}): Promise<{ service: RealtimeServer; url: string; clock: TestClock }> {
  const clock: TestClock = { now: 0 };
  let playerSequence = 0;
  let pickupSequence = 0;
  let roomSequence = 0;
  const roomCodes = ['ABCDEFGH', 'BCDEFGHJ', 'CDEFGHJK'];
  const service = createRealtimeServer({
    config: {
      maxPlayers: options.maxPlayers ?? 4,
      lobbyCapacity: options.lobbyCapacity ?? 4,
      snapshotHz: 1,
      resumeTtlMs: options.resumeTtlMs ?? 5_000,
      logLevel: 'silent',
      publicOrigin: null,
      worldId: 'san-salvador',
      guidesEnabled: false,
      freeRoamCollectiblesEnabled: options.enabled ?? true,
    },
    world: {
      now: () => clock.now,
      random: () => 0,
      playerIdFactory: () => `player-${++playerSequence}`,
      tokenFactory: () => `resume-token-${playerSequence.toString().padStart(8, '0')}`,
      roomCodeFactory: () => roomCodes[roomSequence++] ?? 'DEFGHJKM',
      race: {
        timing: { countdownMs: 10_000, timeLimitMs: 90_000, resultsMs: 8_000 },
      },
      freeRoam: {
        random: () => 0,
        pickupIdFactory: () => `pickup-${++pickupSequence}`,
        refillIntervalMs: options.refillIntervalMs ?? 0,
        pickupTtlMs: 60_000,
        streakWindowMs: 8_000,
        captureRadiusMeters: options.captureRadiusMeters ?? 8,
        minSpawnDistanceMeters: 1,
        maxSpawnDistanceMeters: 1,
        pickupSeparationMeters: 10_000,
        humanClearanceMeters: 0,
        maxSpawnAttemptsPerPickup: 1,
      },
    },
  });
  services.push(service);
  const address = (await service.listen(0, '127.0.0.1')) as AddressInfo;
  return { service, url: `http://127.0.0.1:${address.port}`, clock };
}

function emitState(
  socket: TestClient,
  sequence: number,
  coordinate: [number, number],
  now: number,
): void {
  socket.emit('player:state', {
    seq: sequence,
    longitude: coordinate[0],
    latitude: coordinate[1],
    heading: 0,
    speed: 0,
    clientTime: now,
  });
}

describe('Racha SV realtime integration', () => {
  it('keeps the entire feature inert when disabled', async () => {
    const { service, url } = await startServer({ enabled: false });
    const socket = await connect(url);
    const joined = await join(socket, profile('Sin racha'));

    expect(joined.freeRoam).toMatchObject({
      enabled: false,
      revision: 0,
      pickups: [],
      standings: [],
      self: null,
    });
    service.world.tick();
    expect(service.world.getHealth()).toMatchObject({
      players: 1,
      freeRoam: { enabled: false, rooms: 0, pickups: 0 },
    });
  });

  it('closes the active streak and removes pickups while subscribed to the playlist', async () => {
    const { service, url, clock } = await startServer();
    const socket = await connect(url);
    const joined = await join(socket, profile('Playlist'));

    const spawnedPromise = waitForDelta(socket, (delta) => delta.upsertedPickups.length === 1);
    service.world.tick();
    const spawned = await spawnedPromise;
    const pickup = spawned.upsertedPickups[0]!;

    clock.now = 10;
    const awardPromise = waitForAward(socket);
    emitState(socket, 0, [pickup.longitude, pickup.latitude], clock.now);
    expect(await awardPromise).toMatchObject({ currentStreak: 1, bestStreak: 1 });

    clock.now = 210;
    const replacementPromise = waitForDelta(
      socket,
      (delta) => delta.upsertedPickups.length === 1,
    );
    service.world.tick();
    const replacement = (await replacementPromise).upsertedPickups[0]!;

    clock.now = 410;
    const closedPromise = waitForDelta(
      socket,
      (delta) => delta.standings.some(
        (standing) => standing.playerId === joined.selfId && standing.currentStreak === 0,
      ),
    );
    const countdownPromise = waitForRace(
      socket,
      (state) => state.status === 'countdown' && state.subscribedPlayerIds.includes(joined.selfId),
    );
    const removedPromise = waitForDelta(
      socket,
      (delta) => delta.removedPickupIds.includes(replacement.pickupId),
    );
    socket.emit('race:join');
    service.world.tick();
    await Promise.all([closedPromise, countdownPromise, removedPromise]);

    const unexpectedAwards: FreeRoamAward[] = [];
    socket.on('free-roam:award', (award) => unexpectedAwards.push(award));
    emitState(socket, 1, [replacement.longitude, replacement.latitude], clock.now);
    await new Promise<void>((resolve) => setTimeout(resolve, 50));

    const room = service.world.rooms.get(joined.roomCode)!;
    expect(room.freeRoam.pickupCount).toBe(0);
    expect(room.freeRoam.getState(joined.selfId, clock.now).self).toMatchObject({
      currentStreak: 0,
      bestStreak: 1,
      auraTier: 0,
    });
    expect(unexpectedAwards).toEqual([]);
  });

  it('preserves identity, current streak and best streak across a valid resume', async () => {
    const { service, url, clock } = await startServer({ resumeTtlMs: 2_000 });
    const socket = await connect(url);
    const joined = await join(socket, profile('Retorno'));
    const spawnedPromise = waitForDelta(socket, (delta) => delta.upsertedPickups.length === 1);
    service.world.tick();
    const pickup = (await spawnedPromise).upsertedPickups[0]!;

    clock.now = 10;
    const awardPromise = waitForAward(socket);
    emitState(socket, 0, [pickup.longitude, pickup.latitude], clock.now);
    const award = await awardPromise;
    socket.disconnect();
    await waitForCondition(
      'resume reservation',
      () => service.world.getHealth().reservedSessions === 1,
    );

    clock.now = 500;
    const resumedSocket = await connect(url);
    const resumed = await join(
      resumedSocket,
      profile('Retorno', joined.roomCode, joined.resumeToken),
    );

    expect(resumed).toMatchObject({ selfId: joined.selfId, resumed: true });
    expect(resumed.freeRoam.self).toMatchObject({
      playerId: joined.selfId,
      currentStreak: award.currentStreak,
      bestStreak: award.bestStreak,
      expiresAt: award.expiresAt,
    });
    expect(service.world.getHealth().metrics.activity).toMatchObject({
      freeRoamSessions: 1,
      freeRoamFirstCollects: 1,
    });

    resumedSocket.disconnect();
    await waitForCondition(
      'resumed session reservation',
      () => service.world.getHealth().reservedSessions === 1,
    );
    clock.now = 2_501;
    service.world.tick();
    expect(service.world.getHealth()).toMatchObject({
      players: 0,
      reservedSessions: 0,
      metrics: {
        freeRoamBestStreak: [{ bucket: '1-4', count: 1 }],
      },
    });
  });

  it('isolates two rooms while one shared pickup has exactly one winner', async () => {
    const { service, url, clock } = await startServer({
      maxPlayers: 3,
      lobbyCapacity: 2,
      captureRadiusMeters: 500,
      refillIntervalMs: 10_000,
    });
    const first = await connect(url);
    const firstJoined = await join(first, profile('Primero'));
    const second = await connect(url);
    const secondJoined = await join(second, profile('Segundo'));
    const third = await connect(url);
    const thirdJoined = await join(third, profile('Tercero'));

    expect(secondJoined.roomCode).toBe(firstJoined.roomCode);
    expect(thirdJoined.roomCode).not.toBe(firstJoined.roomCode);

    const firstSpawn = waitForDelta(first, (delta) => delta.upsertedPickups.length === 1);
    const secondSpawn = waitForDelta(second, (delta) => delta.upsertedPickups.length === 1);
    const thirdSpawn = waitForDelta(third, (delta) => delta.upsertedPickups.length === 1);
    service.world.tick();
    const [firstDelta, secondDelta, thirdDelta] = await Promise.all([
      firstSpawn,
      secondSpawn,
      thirdSpawn,
    ]);
    const sharedPickup = firstDelta.upsertedPickups[0]!;
    const isolatedPickup = thirdDelta.upsertedPickups[0]!;

    expect(secondDelta.upsertedPickups[0]).toEqual(sharedPickup);
    expect(isolatedPickup.pickupId).not.toBe(sharedPickup.pickupId);

    const firstAwards: FreeRoamAward[] = [];
    const secondAwards: FreeRoamAward[] = [];
    const thirdAwards: FreeRoamAward[] = [];
    const firstRemovals: string[] = [];
    const secondRemovals: string[] = [];
    const thirdRemovals: string[] = [];
    first.on('free-roam:award', (award) => firstAwards.push(award));
    second.on('free-roam:award', (award) => secondAwards.push(award));
    third.on('free-roam:award', (award) => thirdAwards.push(award));
    first.on('free-roam:delta', (delta) => firstRemovals.push(...delta.removedPickupIds));
    second.on('free-roam:delta', (delta) => secondRemovals.push(...delta.removedPickupIds));
    third.on('free-roam:delta', (delta) => thirdRemovals.push(...delta.removedPickupIds));

    clock.now = 10;
    emitState(first, 0, [firstJoined.spawn.longitude, firstJoined.spawn.latitude], clock.now);
    emitState(second, 0, [secondJoined.spawn.longitude, secondJoined.spawn.latitude], clock.now);
    await waitForCondition(
      'one shared pickup winner',
      () => firstAwards.length + secondAwards.length >= 1,
    );
    await new Promise<void>((resolve) => setTimeout(resolve, 60));

    expect(firstAwards.length + secondAwards.length).toBe(1);
    expect([...firstAwards, ...secondAwards][0]?.pickupId).toBe(sharedPickup.pickupId);
    clock.now = 199;
    service.world.tick();
    await new Promise<void>((resolve) => setTimeout(resolve, 30));
    expect(firstRemovals).not.toContain(sharedPickup.pickupId);
    expect(secondRemovals).not.toContain(sharedPickup.pickupId);

    clock.now = 200;
    service.world.tick();
    await waitForCondition(
      'coalesced room removal delta at five hertz',
      () => firstRemovals.includes(sharedPickup.pickupId) &&
        secondRemovals.includes(sharedPickup.pickupId),
    );
    expect(firstRemovals).toContain(sharedPickup.pickupId);
    expect(secondRemovals).toContain(sharedPickup.pickupId);
    expect(thirdRemovals).not.toContain(sharedPickup.pickupId);
    expect(thirdAwards).toEqual([]);
    expect(service.world.rooms.get(firstJoined.roomCode)?.freeRoam.pickupCount).toBe(0);
    expect(service.world.rooms.get(thirdJoined.roomCode)?.freeRoam.pickupCount).toBe(1);
  });
});
