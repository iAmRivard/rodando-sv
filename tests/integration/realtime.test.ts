import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { io as connectSocket, type Socket } from 'socket.io-client';
import { createRealtimeServer, type RealtimeServer } from '../../server/app.js';
import type {
  ClientToServerEvents,
  JoinProfile,
  PlayerCorrection,
  RaceGate,
  RaceState,
  ServerToClientEvents,
  SocialSignal,
  SystemError,
  WorldJoined,
  WorldSnapshot,
} from '../../shared/contracts.js';
import { distanceMeters, moveCoordinate } from '../../shared/geo.js';
import { SPAWN_POINTS } from '../../shared/world.js';

type TestClient = Socket<ServerToClientEvents, ClientToServerEvents>;

const clients: TestClient[] = [];
const services: RealtimeServer[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) client.disconnect();
  for (const service of services.splice(0)) await service.close();
});

function timeout<T>(label: string, ms = 2_500): Promise<T> {
  return new Promise((_, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${label}`)), ms);
    timer.unref();
  });
}

async function waitForCondition(
  label: string,
  predicate: () => boolean,
  ms = 2_500,
): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function startServer(
  maxPlayers = 4,
  joinTimeoutMs = 10_000,
  publicOrigin: string | null = null,
  resumeTtlMs = 500,
  random: () => number = () => 0,
  raceStart?: [number, number],
  lobbyCapacity = Math.min(maxPlayers, 32),
  roomCodeFactory?: () => string,
  raceGates?: RaceGate[],
): Promise<{ service: RealtimeServer; url: string }> {
  const firstSpawn = SPAWN_POINTS[0]!;
  const secondAvailableSpawn = SPAWN_POINTS[2]!;
  const testStart: [number, number] =
    raceStart ??
    [
      (firstSpawn.longitude + secondAvailableSpawn.longitude) / 2,
      (firstSpawn.latitude + secondAvailableSpawn.latitude) / 2,
    ];
  const finish = moveCoordinate(testStart, 90, 1);
  const service = createRealtimeServer({
    config: {
      maxPlayers,
      lobbyCapacity,
      snapshotHz: 20,
      resumeTtlMs,
      logLevel: 'silent',
      publicOrigin,
      worldId: 'san-salvador',
    },
    world: {
      random,
      roomCodeFactory,
      joinTimeoutMs,
      race: {
        gates: raceGates ?? [
          {
            index: 0,
            center: testStart,
            radiusMeters: 80,
          },
          { index: 1, center: finish, radiusMeters: 80 },
        ],
        timing: { countdownMs: 200, timeLimitMs: 1_000, resultsMs: 80 },
        gridLockLeadMs: 50,
      },
    },
  });
  services.push(service);
  const address = (await service.listen(0, '127.0.0.1')) as AddressInfo;
  return { service, url: `http://127.0.0.1:${address.port}` };
}

function createClient(
  url: string,
  autoConnect = true,
  origin?: string,
): TestClient {
  const socket = connectSocket(url, {
    path: '/socket.io/',
    transports: ['websocket'],
    forceNew: true,
    reconnection: false,
    autoConnect,
    extraHeaders: origin ? { Origin: origin } : undefined,
  });
  clients.push(socket);
  return socket;
}

async function connect(url: string, origin?: string): Promise<TestClient> {
  const socket = createClient(url, true, origin);
  await Promise.race([
    new Promise<void>((resolve, reject) => {
      socket.once('connect', () => resolve());
      socket.once('connect_error', reject);
    }),
    timeout<void>('socket connection'),
  ]);
  return socket;
}

function waitForDisconnect(socket: TestClient): Promise<string> {
  if (socket.disconnected) return Promise.resolve('already-disconnected');
  return Promise.race([
    new Promise<string>((resolve) => socket.once('disconnect', resolve)),
    timeout<string>('socket disconnect'),
  ]);
}

function join(socket: TestClient, profile: JoinProfile): Promise<WorldJoined> {
  const result = Promise.race([
    new Promise<WorldJoined>((resolve) => socket.once('world:joined', resolve)),
    timeout<WorldJoined>('world:joined'),
  ]);
  socket.emit('world:join', profile);
  return result;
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

function waitForError(socket: TestClient, code: SystemError['code']): Promise<SystemError> {
  return Promise.race([
    new Promise<SystemError>((resolve) => {
      const listener = (error: SystemError): void => {
        if (error.code !== code) return;
        socket.off('system:error', listener);
        resolve(error);
      };
      socket.on('system:error', listener);
    }),
    timeout<SystemError>(`system error ${code}`),
  ]);
}

function waitForCorrection(socket: TestClient): Promise<PlayerCorrection> {
  return Promise.race([
    new Promise<PlayerCorrection>((resolve) => socket.once('player:correction', resolve)),
    timeout<PlayerCorrection>('player correction'),
  ]);
}

const ana: JoinProfile = { nickname: 'Ana', body: 'torogoz', color: 'cielo' };
const beto: JoinProfile = { nickname: 'Beto', body: 'coyote-4x4', color: 'magma' };

describe('realtime world', () => {
  it('serves health, exchanges movement, runs a duel and resumes a player', async () => {
    const { url } = await startServer();
    const healthResponse = await fetch(`${url}/healthz`);
    expect(healthResponse.status).toBe(200);
    expect(await healthResponse.json()).toMatchObject({
      ok: true,
      worldId: 'san-salvador',
      players: 0,
      capacity: 4,
    });

    const first = await connect(url);
    const second = await connect(url);
    const joinedFirst = await join(first, ana);
    const joinedSecond = await join(second, beto);
    expect(joinedFirst.selfId).not.toBe(joinedSecond.selfId);

    const moved = moveCoordinate(
      [joinedFirst.spawn.longitude, joinedFirst.spawn.latitude],
      90,
      1,
    );
    const movementSeen = waitForSnapshot(second, (snapshot) => {
      const remote = snapshot.players.find(
        (entry) => entry.playerId === joinedFirst.selfId,
      );
      return Boolean(remote && Math.abs(remote.longitude - moved[0]) < 0.000_000_1);
    });
    first.emit('player:state', {
      seq: 0,
      longitude: moved[0],
      latitude: moved[1],
      heading: 90,
      speed: 4,
      clientTime: Date.now(),
    });
    const snapshot = await movementSeen;
    expect(snapshot.players.map((entry) => entry.playerId)).toEqual(
      expect.arrayContaining([joinedFirst.selfId, joinedSecond.selfId]),
    );

    const countdown = waitForRace(
      first,
      (state) => state.status === 'countdown' && state.participants.length === 2,
    );
    const firstGrid = waitForCorrection(first);
    const secondGrid = waitForCorrection(second);
    first.emit('race:join');
    second.emit('race:join');
    const [firstPlacement, secondPlacement] = await Promise.all([firstGrid, secondGrid]);
    expect(firstPlacement.state.latitude).not.toBe(secondPlacement.state.latitude);
    const sharedCountdown = await countdown;
    expect(sharedCountdown.status).toBe('countdown');
    expect(sharedCountdown.participants.map((entry) => entry.gridPosition)).toEqual([1, 2]);
    expect(sharedCountdown.participants.every((entry) => entry.status === 'ready')).toBe(true);
    const running = waitForRace(first, (state) => state.status === 'running');
    await running;

    const results = waitForRace(
      first,
      (state) =>
        state.status === 'results' &&
        state.participants.filter((entry) => entry.status === 'finished').length === 2,
    );
    first.emit('player:state', {
      seq: 1,
      longitude: firstPlacement.state.longitude,
      latitude: firstPlacement.state.latitude,
      heading: firstPlacement.state.heading,
      speed: 0,
      clientTime: Date.now(),
    });
    second.emit('player:state', {
      seq: 0,
      longitude: secondPlacement.state.longitude,
      latitude: secondPlacement.state.latitude,
      heading: secondPlacement.state.heading,
      speed: 0,
      clientTime: Date.now(),
    });
    const finished = await results;
    expect(finished.standings).toHaveLength(2);

    const left = Promise.race([
      new Promise<string>((resolve) => second.once('player:left', resolve)),
      timeout<string>('player:left'),
    ]);
    first.disconnect();
    expect(await left).toBe(joinedFirst.selfId);

    const resumedSocket = await connect(url);
    const resumed = await join(resumedSocket, {
      ...ana,
      resumeToken: joinedFirst.resumeToken,
    });
    expect(resumed.resumed).toBe(true);
    expect(resumed.selfId).toBe(joinedFirst.selfId);
    expect(resumed.spawn.longitude).toBeCloseTo(firstPlacement.state.longitude, 7);
    expect(resumed.resumeToken).not.toBe(joinedFirst.resumeToken);
  });

  it('supports a solo sprint and rejects joins beyond world capacity', async () => {
    const { url } = await startServer(1);
    const first = await connect(url);
    const joined = await join(first, ana);
    const second = await connect(url);
    const fullError = waitForError(second, 'SERVER_FULL');
    second.emit('world:join', beto);
    expect(await fullError).toMatchObject({ code: 'SERVER_FULL', recoverable: true });

    const soloGrid = waitForCorrection(first);
    first.emit('race:join');
    const soloPlacement = await soloGrid;
    await waitForRace(first, (state) => state.status === 'running');
    const results = waitForRace(
      first,
      (state) => state.status === 'results' && state.participants[0]?.status === 'finished',
    );
    first.emit('player:state', {
      seq: 0,
      longitude: soloPlacement.state.longitude,
      latitude: soloPlacement.state.latitude,
      heading: soloPlacement.state.heading,
      speed: 0,
      clientTime: Date.now(),
    });
    const state = await results;
    expect(state.standings).toHaveLength(1);
    expect(state.standings[0]!.playerId).toBe(joined.selfId);
  });

  it('finishes a sprint at 38 m/s when a delayed update sweeps across the gate', async () => {
    const start: [number, number] = [
      SPAWN_POINTS[0]!.longitude,
      SPAWN_POINTS[0]!.latitude,
    ];
    const finish = moveCoordinate(start, 90, 14);
    const afterFinish = moveCoordinate(start, 90, 18);
    const { url } = await startServer(
      1,
      10_000,
      null,
      500,
      () => 0,
      start,
      1,
      undefined,
      [
        { index: 0, center: start, radiusMeters: 2 },
        { index: 1, center: finish, radiusMeters: 2 },
      ],
    );
    const socket = await connect(url);
    await join(socket, ana);
    const grid = waitForCorrection(socket);
    socket.emit('race:join');
    await grid;
    await waitForRace(socket, (state) => state.status === 'running');

    let unexpectedCorrections = 0;
    socket.on('player:correction', () => {
      unexpectedCorrections += 1;
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 480));
    const results = waitForRace(
      socket,
      (state) => state.status === 'results' && state.participants[0]?.status === 'finished',
    );
    socket.emit('player:state', {
      seq: 0,
      longitude: afterFinish[0],
      latitude: afterFinish[1],
      heading: 90,
      speed: 38,
      clientTime: Date.now(),
    });

    expect((await results).standings).toHaveLength(1);
    expect(unexpectedCorrections).toBe(0);
  });

  it('expires idle sockets, never snapshots them and leaves capacity reusable', async () => {
    const { url } = await startServer(2, 120);
    const playerSocket = await connect(url);
    await join(playerSocket, ana);

    const idleSocket = await connect(url);
    let idleSnapshots = 0;
    idleSocket.on('world:snapshot', () => {
      idleSnapshots += 1;
    });
    const idleExpired = waitForError(idleSocket, 'NOT_JOINED');
    const idleDisconnected = waitForDisconnect(idleSocket);

    expect(await idleExpired).toMatchObject({ code: 'NOT_JOINED' });
    await idleDisconnected;
    expect(idleSnapshots).toBe(0);

    const replacement = await connect(url);
    const unavailable = waitForError(replacement, 'ROOM_NOT_FOUND');
    replacement.emit('world:join', { ...beto, roomCode: 'ZZZZZZZZ' });
    expect(await unavailable).toMatchObject({ code: 'ROOM_NOT_FOUND' });
    await waitForDisconnect(replacement);
    const reconnected = Promise.race([
      new Promise<void>((resolve, reject) => {
        replacement.once('connect', () => resolve());
        replacement.once('connect_error', reject);
      }),
      timeout<void>('manual reconnect'),
    ]);
    replacement.connect();
    await reconnected;
    const joinedReplacement = await join(replacement, beto);
    expect(joinedReplacement.resumed).toBe(false);
  });

  it('allows the configured or absent Origin and rejects a different WebSocket Origin', async () => {
    const allowedOrigin = 'https://rodando.example';
    const { url } = await startServer(3, 10_000, allowedOrigin);

    const browserClient = await connect(url, allowedOrigin);
    expect((await join(browserClient, ana)).worldId).toBe('san-salvador');

    const cliClient = await connect(url);
    expect((await join(cliClient, beto)).worldId).toBe('san-salvador');

    const maliciousClient = createClient(url, false, 'https://malicioso.example');
    const rejected = Promise.race([
      new Promise<Error>((resolve) => maliciousClient.once('connect_error', resolve)),
      timeout<Error>('malicious Origin rejection'),
    ]);
    maliciousClient.connect();
    expect((await rejected).message).toBeTruthy();
    expect(maliciousClient.connected).toBe(false);
  });

  it('assigns a new identity and spawn after a resume token expires', async () => {
    let spawnSelection = 0;
    const { url } = await startServer(
      2,
      10_000,
      null,
      100,
      () => (spawnSelection++ === 0 ? 0 : 0.999_999),
    );
    const firstSocket = await connect(url);
    const firstJoin = await join(firstSocket, ana);
    firstSocket.disconnect();
    await new Promise<void>((resolve) => setTimeout(resolve, 140));

    const returningSocket = await connect(url);
    const returningJoin = await join(returningSocket, {
      ...ana,
      resumeToken: firstJoin.resumeToken,
    });
    expect(returningJoin.resumed).toBe(false);
    expect(returningJoin.selfId).not.toBe(firstJoin.selfId);
    expect(returningJoin.spawn.id).not.toBe(firstJoin.spawn.id);
  });

  it('removes a forward-spawn advantage with an authoritative grid correction', async () => {
    const spawn = SPAWN_POINTS[0]!;
    const spawnCoordinate: [number, number] = [spawn.longitude, spawn.latitude];
    const startBehindSpawn = moveCoordinate(spawnCoordinate, 270, 100);
    const { url } = await startServer(
      2,
      10_000,
      null,
      500,
      () => 0,
      startBehindSpawn,
    );
    const socket = await connect(url);
    const joined = await join(socket, ana);
    expect(
      distanceMeters(
        [joined.spawn.longitude, joined.spawn.latitude],
        startBehindSpawn,
      ),
    ).toBeGreaterThan(90);

    const gridCorrection = waitForCorrection(socket);
    const running = waitForRace(socket, (state) => state.status === 'running');
    socket.emit('race:join');
    const grid = await gridCorrection;
    const gridCoordinate: [number, number] = [grid.state.longitude, grid.state.latitude];
    expect(distanceMeters(gridCoordinate, startBehindSpawn)).toBeLessThan(80);
    expect(grid.state.speed).toBe(0);
    expect(grid.state.heading).toBeCloseTo(90, 2);

    socket.emit('player:state', {
      seq: 0,
      longitude: joined.spawn.longitude,
      latitude: joined.spawn.latitude,
      heading: joined.spawn.heading,
      speed: 0,
      clientTime: Date.now(),
    });
    expect((await running).participants[0]).toMatchObject({ status: 'racing' });
  });

  it('resumes the same heat when a reserved disconnection crosses the start', async () => {
    const { service, url } = await startServer(2, 10_000, null, 800);
    const socket = await connect(url);
    const joined = await join(socket, ana);
    const gridCorrection = waitForCorrection(socket);
    socket.emit('race:join');
    await gridCorrection;
    socket.disconnect();

    await waitForCondition(
      'reserved heat to start',
      () => service.world.rooms.rooms[0]?.race.getState().status === 'running',
    );
    const resumedSocket = await connect(url);
    const resumed = await join(resumedSocket, {
      ...ana,
      resumeToken: joined.resumeToken,
    });
    expect(resumed).toMatchObject({ resumed: true, selfId: joined.selfId });
    expect(resumed.race).toMatchObject({
      status: 'running',
      participants: [
        expect.objectContaining({
          playerId: joined.selfId,
          status: 'racing',
        }),
      ],
      queuedPlayerIds: [],
    });
  });

  it('does not renumber or recorrect the remaining grid after a post-cutoff leave', async () => {
    const { url } = await startServer(2);
    const first = await connect(url);
    const second = await connect(url);
    const joinedFirst = await join(first, ana);
    const joinedSecond = await join(second, beto);
    const countdown = waitForRace(
      second,
      (state) => state.status === 'countdown' && state.participants.length === 2,
    );
    first.emit('race:join');
    second.emit('race:join');
    await countdown;
    const lockedState = await waitForRace(
      second,
      (state) =>
        state.status === 'countdown' &&
        state.gridLocksAt !== null &&
        Date.now() >= state.gridLocksAt,
    );
    const originalGridPosition = lockedState.participants.find(
      (participant) => participant.playerId === joinedSecond.selfId,
    )!.gridPosition;

    let correctionsAfterCutoff = 0;
    second.on('player:correction', () => {
      correctionsAfterCutoff += 1;
    });
    const afterLeave = waitForRace(
      second,
      (state) =>
        !state.subscribedPlayerIds.includes(joinedFirst.selfId) &&
        state.participants.some((participant) => participant.playerId === joinedSecond.selfId),
    );
    first.emit('race:leave');
    const stable = await afterLeave;
    expect(
      stable.participants.find((participant) => participant.playerId === joinedSecond.selfId)
        ?.gridPosition,
    ).toBe(originalGridPosition);
    expect(correctionsAfterCutoff).toBe(0);
  });

  it('fills twelve-player public rooms, honors invite codes and isolates snapshots', async () => {
    const roomCodes = ['ABCDEFGH', 'BCDEFGHJ'];
    const { url } = await startServer(
      14,
      10_000,
      null,
      500,
      () => 0,
      undefined,
      12,
      () => roomCodes.shift() ?? 'CDEFGHJK',
    );
    const joined: WorldJoined[] = [];
    const sockets: TestClient[] = [];
    for (let index = 0; index < 13; index += 1) {
      const socket = await connect(url);
      sockets.push(socket);
      joined.push(
        await join(socket, {
          nickname: `P${index}`,
          body: 'torogoz',
          color: 'cielo',
        }),
      );
    }
    expect(new Set(joined.slice(0, 12).map((entry) => entry.roomCode))).toEqual(
      new Set(['ABCDEFGH']),
    );
    expect(joined[12]!.roomCode).toBe('BCDEFGHJ');
    expect(joined.every((entry) => entry.roomCapacity === 12)).toBe(true);

    const invited = await connect(url);
    const full = waitForError(invited, 'ROOM_FULL');
    invited.emit('world:join', { ...ana, roomCode: 'ABCDEFGH' });
    expect(await full).toMatchObject({ code: 'ROOM_FULL', recoverable: true });

    const joinedInvite = join(invited, { ...ana, roomCode: 'BCDEFGHJ' });
    expect((await joinedInvite).roomCode).toBe('BCDEFGHJ');
    const isolated = await waitForSnapshot(
      sockets[12]!,
      (snapshot) => snapshot.players.length === 2,
    );
    expect(isolated.players.some((entry) => entry.playerId === joined[0]!.selfId)).toBe(false);

    sockets[0]!.disconnect();
    const transferSocket = await connect(url);
    const transferred = await join(transferSocket, {
      ...ana,
      resumeToken: joined[0]!.resumeToken,
      roomCode: 'BCDEFGHJ',
    });
    expect(transferred).toMatchObject({ roomCode: 'BCDEFGHJ', resumed: false });
    expect(transferred.selfId).not.toBe(joined[0]!.selfId);
    const health = await (await fetch(`${url}/healthz`)).json() as {
      players: number;
      reservedSessions: number;
    };
    expect(health).toMatchObject({ players: 14, reservedSessions: 0 });
    const sourceRoom = await waitForSnapshot(
      sockets[1]!,
      (snapshot) => snapshot.players.length === 11,
    );
    expect(sourceRoom.players.some((entry) => entry.playerId === joined[0]!.selfId)).toBe(false);
    const targetRoom = await waitForSnapshot(
      sockets[12]!,
      (snapshot) => snapshot.players.length === 3,
    );
    expect(targetRoom.players.some((entry) => entry.playerId === transferred.selfId)).toBe(true);
  });

  it('keeps thirty-two players in one public paseo', async () => {
    const { url } = await startServer(32);
    const joined: WorldJoined[] = [];
    for (let index = 0; index < 32; index += 1) {
      const socket = await connect(url);
      joined.push(
        await join(socket, {
          nickname: `P${index}`,
          body: 'torogoz',
          color: 'cielo',
        }),
      );
    }

    expect(new Set(joined.map((entry) => entry.roomCode)).size).toBe(1);
    expect(joined.every((entry) => entry.roomCapacity === 32)).toBe(true);
    expect(joined.at(-1)!.players).toHaveLength(32);
  });

  it('runs twelve-player heats, prioritizes eight waiting drivers and keeps queue on resume', async () => {
    const { url } = await startServer(20);
    const sockets: TestClient[] = [];
    const joined: WorldJoined[] = [];
    for (let index = 0; index < 20; index += 1) {
      const socket = await connect(url);
      sockets.push(socket);
      joined.push(
        await join(socket, {
          nickname: `P${index}`,
          body: 'torogoz',
          color: 'cielo',
        }),
      );
    }

    const firstHeat = waitForRace(
      sockets[0]!,
      (state) =>
        state.status === 'countdown' &&
        state.subscribedPlayerIds.length === 20 &&
        state.participants.length === 12,
    );
    const secondHeat = waitForRace(
      sockets[0]!,
      (state) => state.status === 'countdown' && state.roundNumber === 2,
    );
    for (const socket of sockets) socket.emit('race:join');
    const initial = await firstHeat;
    const waitingIds = [...initial.queuedPlayerIds];
    expect(initial.heatCapacity).toBe(12);
    expect(waitingIds).toHaveLength(8);

    const resumedIndex = joined.findIndex((entry) => entry.selfId === waitingIds[0]);
    sockets[resumedIndex]!.disconnect();
    const resumedSocket = await connect(url);
    const resumed = await join(resumedSocket, {
      nickname: `P${resumedIndex}`,
      body: 'torogoz',
      color: 'cielo',
      resumeToken: joined[resumedIndex]!.resumeToken,
    });
    expect(resumed).toMatchObject({
      resumed: true,
      selfId: joined[resumedIndex]!.selfId,
    });
    expect(resumed.race.queuedPlayerIds).toContain(joined[resumedIndex]!.selfId);

    const next = await secondHeat;
    expect(next.participants.slice(0, 8).map((entry) => entry.playerId)).toEqual(
      waitingIds,
    );
    expect(next.queuedPlayerIds).toHaveLength(8);
  });

  it('scopes social signals by room, enforces cooldowns and aggregates client metrics', async () => {
    const roomCodes = ['ABCDEFGH', 'BCDEFGHJ'];
    const { url } = await startServer(
      3,
      10_000,
      null,
      500,
      () => 0,
      undefined,
      2,
      () => roomCodes.shift() ?? 'CDEFGHJK',
    );
    const first = await connect(url);
    const second = await connect(url);
    const third = await connect(url);
    const firstJoin = await join(first, ana);
    const secondJoin = await join(second, beto);
    const thirdJoin = await join(third, {
      nickname: 'Ceci',
      body: 'volcan-gt',
      color: 'bosque',
    });
    expect(firstJoin.roomCode).toBe(secondJoin.roomCode);
    expect(thirdJoin.roomCode).not.toBe(firstJoin.roomCode);

    let thirdSignals = 0;
    third.on('social:signal', () => {
      thirdSignals += 1;
    });
    const selfSignal = Promise.race([
      new Promise<SocialSignal>((resolve) => first.once('social:signal', resolve)),
      timeout<SocialSignal>('self social signal'),
    ]);
    const nearbySignal = Promise.race([
      new Promise<SocialSignal>((resolve) => second.once('social:signal', resolve)),
      timeout<SocialSignal>('nearby social signal'),
    ]);
    first.emit('social:action', { kind: 'horn' });
    expect(await selfSignal).toMatchObject({
      playerId: firstJoin.selfId,
      action: { kind: 'horn' },
    });
    const nearby = await nearbySignal;
    expect(nearby.expiresAt - nearby.serverTime).toBe(1_200);
    first.emit('social:action', { kind: 'horn' });

    first.emit('client:metric', {
      name: 'map-ready',
      bucket: '1-3s',
      device: 'mobile',
    });
    first.emit('client:metric', {
      name: 'map-ready',
      bucket: '3-5s',
      device: 'mobile',
    });
    first.emit('client:metric', { name: 'invite-shared', device: 'mobile' });
    first.emit('client:metric', {
      name: 'session-depth',
      milestone: '2m',
      device: 'mobile',
    });
    first.emit('client:metric', {
      name: 'session-depth',
      milestone: '5m',
      device: 'mobile',
    });
    first.emit('client:metric', {
      name: 'session-depth',
      milestone: '2m',
      device: 'mobile',
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 30));

    const health = (await (await fetch(`${url}/healthz`)).json()) as {
      metrics: {
        activity: { socialSignals: number; socialRejected: number };
        client: Array<{ name: string; count: number }>;
      };
    };
    expect(health.metrics.activity).toMatchObject({ socialSignals: 1, socialRejected: 1 });
    expect(health.metrics.client).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'map-ready', entryOccupancy: '1', count: 1 }),
        expect.objectContaining({ name: 'invite-shared', count: 1 }),
        expect.objectContaining({
          name: 'session-depth',
          milestone: '2m',
          count: 1,
        }),
        expect.objectContaining({
          name: 'session-depth',
          milestone: '5m',
          count: 1,
        }),
      ]),
    );
    expect(thirdSignals).toBe(0);
  });

  it('preserves the entry cohort and maximum speed across a short reconnection', async () => {
    const { url } = await startServer(2, 10_000, null, 100);
    const first = await connect(url);
    const firstJoin = await join(first, ana);
    first.emit('client:metric', {
      name: 'map-ready',
      bucket: '1-3s',
      device: 'mobile',
    });
    first.emit('player:state', {
      seq: 0,
      longitude: firstJoin.spawn.longitude,
      latitude: firstJoin.spawn.latitude,
      heading: firstJoin.spawn.heading,
      speed: 30,
      clientTime: Date.now(),
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 30));
    first.disconnect();

    const returning = await connect(url);
    const resumed = await join(returning, {
      ...ana,
      resumeToken: firstJoin.resumeToken,
    });
    expect(resumed).toMatchObject({ resumed: true, selfId: firstJoin.selfId });
    returning.emit('client:metric', {
      name: 'session-depth',
      milestone: '5m',
      device: 'mobile',
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 30));
    returning.disconnect();
    await new Promise<void>((resolve) => setTimeout(resolve, 180));

    const health = await (await fetch(`${url}/healthz`)).json() as {
      metrics: {
        client: Array<{ name: string; entryOccupancy: string | null; count: number }>;
        sessionMaximumSpeed: Array<{ device: string; bucket: string; count: number }>;
      };
    };
    expect(health.metrics.client).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'map-ready', entryOccupancy: '1', count: 1 }),
      expect.objectContaining({
        name: 'session-depth',
        entryOccupancy: '1',
        count: 1,
      }),
    ]));
    expect(health.metrics.sessionMaximumSpeed).toContainEqual({
      device: 'mobile',
      bucket: '50-80%',
      count: 1,
    });
    const anonymousMetrics = JSON.stringify(health.metrics);
    expect(anonymousMetrics).not.toContain('Ana');
    expect(anonymousMetrics).not.toContain(firstJoin.selfId);
    expect(anonymousMetrics).not.toContain(firstJoin.resumeToken);
    expect(anonymousMetrics).not.toContain(String(firstJoin.spawn.longitude));
  });
});
