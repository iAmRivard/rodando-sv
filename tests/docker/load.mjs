import assert from 'node:assert/strict';
import { io } from 'socket.io-client';

const loadUrl = new URL(process.env.LOAD_URL ?? 'http://127.0.0.1:8080');
const clientCount = Number(process.env.LOAD_CLIENTS ?? 32);
const durationMs = Number(process.env.LOAD_DURATION_MS ?? 5_000);
const timeoutMs = Number(process.env.LOAD_TIMEOUT_MS ?? 15_000);
const drainTimeoutMs = Number(process.env.LOAD_DRAIN_TIMEOUT_MS ?? 5_000);
const expectedRoomCapacity = Number(process.env.EXPECTED_LOBBY_CAPACITY ?? 32);
const localHosts = new Set(['127.0.0.1', 'localhost', '::1']);

assert.ok(['http:', 'https:'].includes(loadUrl.protocol), 'LOAD_URL must use HTTP or HTTPS.');
assert.ok(Number.isInteger(clientCount) && clientCount >= 1 && clientCount <= 32, 'LOAD_CLIENTS must be between 1 and 32.');
assert.ok(Number.isInteger(durationMs) && durationMs >= 1_000 && durationMs <= 30_000, 'LOAD_DURATION_MS must be between 1000 and 30000.');
assert.ok(Number.isFinite(timeoutMs) && timeoutMs >= 1_000, 'LOAD_TIMEOUT_MS must be at least 1000.');
assert.ok(Number.isFinite(drainTimeoutMs) && drainTimeoutMs >= 0, 'LOAD_DRAIN_TIMEOUT_MS must not be negative.');
if (!localHosts.has(loadUrl.hostname)) {
  assert.equal(
    process.env.LOAD_ALLOW_REMOTE,
    '1',
    'Refusing to load-test a remote host. Set LOAD_ALLOW_REMOTE=1 explicitly.',
  );
}

const bodies = ['torogoz', 'volcan-gt', 'coyote-4x4'];
const colors = ['cielo', 'copinol', 'magma', 'obsidiana', 'bosque', 'arena'];
const records = [];
const playerRooms = new Map();
let joinedAll = false;
let isolationError = null;

async function waitForLocalCapacity() {
  if (!localHosts.has(loadUrl.hostname) || drainTimeoutMs === 0) return;
  const deadline = Date.now() + drainTimeoutMs;
  do {
    const response = await fetch(new URL('/api/healthz', loadUrl), {
      signal: AbortSignal.timeout(timeoutMs),
    });
    assert.equal(response.status, 200, 'Load preflight health must return 200.');
    const health = await response.json();
    if (health.players === 0 && health.reservedSessions === 0) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  } while (Date.now() < deadline);
  throw new Error(
    'Local realtime still has players or resume reservations. Wait for the TTL or restart the test stack.',
  );
}

function withTimeout(label, setup) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out`)), timeoutMs);
    setup(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

async function connectClient(index) {
  const socket = io(loadUrl.origin, {
    path: '/socket.io',
    transports: ['websocket'],
    forceNew: true,
    reconnection: false,
    timeout: timeoutMs,
  });
  const record = {
    index,
    socket,
    joined: null,
    state: null,
    sequence: 0,
    snapshots: 0,
    disconnects: 0,
    errors: [],
  };
  records.push(record);
  socket.on('disconnect', () => {
    record.disconnects += 1;
  });
  socket.on('system:error', (error) => {
    record.errors.push(error.code);
  });
  socket.on('player:correction', (payload) => {
    record.state = payload.state;
  });
  socket.on('world:snapshot', (snapshot) => {
    record.snapshots += 1;
    const humanPlayers = snapshot.players.filter((player) => player.actorType === 'human');
    const own = humanPlayers.find((player) => player.playerId === record.joined?.selfId);
    if (own) record.state = own;
    if (record.joined) {
      if (humanPlayers.length > record.joined.roomCapacity) {
        isolationError = new Error(
          `${record.joined.roomCode} exposed ${humanPlayers.length} humans above capacity ${record.joined.roomCapacity}.`,
        );
      }
      if (joinedAll) {
        for (const player of humanPlayers) {
          const knownRoom = playerRooms.get(player.playerId);
          if (knownRoom && knownRoom !== record.joined.roomCode) {
            isolationError = new Error(
              `Cross-room snapshot leak: ${player.playerId} from ${knownRoom} appeared in ${record.joined.roomCode}.`,
            );
          }
        }
      }
    }
  });

  await withTimeout(`client ${index + 1} connection`, (resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('connect_error', reject);
  });

  const joinedPromise = withTimeout(`client ${index + 1} world:join`, (resolve, reject) => {
    socket.once('world:joined', resolve);
    socket.once('system:error', (error) => reject(new Error(`world:join failed: ${error.code}`)));
  });
  socket.emit('world:join', {
    nickname: `Carga-${String(index + 1).padStart(2, '0')}`,
    body: bodies[index % bodies.length],
    color: colors[index % colors.length],
  });
  record.joined = await joinedPromise;
  assert.match(record.joined.roomCode, /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8}$/);
  assert.equal(record.joined.roomCapacity, expectedRoomCapacity);
  record.state = {
    longitude: record.joined.spawn.longitude,
    latitude: record.joined.spawn.latitude,
    heading: record.joined.spawn.heading,
    speed: 0,
  };
  return record;
}

try {
  await waitForLocalCapacity();
  await Promise.all(Array.from({ length: clientCount }, (_, index) => connectClient(index)));
  for (const record of records) playerRooms.set(record.joined.selfId, record.joined.roomCode);
  joinedAll = true;

  const rooms = new Map();
  for (const record of records) {
    const members = rooms.get(record.joined.roomCode) ?? [];
    members.push(record.joined.selfId);
    rooms.set(record.joined.roomCode, members);
  }
  for (const [roomCode, members] of rooms) {
    assert.ok(
      members.length <= expectedRoomCapacity,
      `${roomCode} assigned ${members.length} load clients above capacity ${expectedRoomCapacity}.`,
    );
  }
  if (clientCount <= expectedRoomCapacity) {
    assert.equal(rooms.size, 1, `${clientCount} clients must share one public ride.`);
  }

  const movementInterval = setInterval(() => {
    const clientTime = Date.now();
    for (const record of records) {
      if (!record.socket.connected || !record.state) continue;
      record.sequence += 1;
      record.socket.emit('player:state', {
        seq: record.sequence,
        longitude: record.state.longitude,
        latitude: record.state.latitude,
        heading: record.state.heading,
        speed: record.state.speed,
        clientTime,
      });
    }
  }, 100);
  await new Promise((resolve) => setTimeout(resolve, durationMs));
  clearInterval(movementInterval);

  if (isolationError) throw isolationError;
  for (const record of records) {
    assert.equal(record.disconnects, 0, `client ${record.index + 1} disconnected during the load window`);
    assert.ok(record.snapshots > 0, `client ${record.index + 1} received no world snapshots`);
    assert.deepEqual(record.errors, [], `client ${record.index + 1} received system errors`);
  }

  const distribution = [...rooms.values()]
    .map((members) => members.length)
    .sort((left, right) => right - left)
    .join('/');
  process.stdout.write(
    `Load smoke passed: ${clientCount} clients, ${rooms.size} public rides (${distribution}), ${durationMs} ms.\n`,
  );
} finally {
  for (const record of records) record.socket.disconnect();
}
