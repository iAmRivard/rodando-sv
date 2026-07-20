import assert from 'node:assert/strict';
import { io } from 'socket.io-client';

const baseUrl = new URL(process.env.BASE_URL ?? 'http://127.0.0.1');
const timeoutMs = Number(process.env.SMOKE_TIMEOUT_MS ?? 10_000);
const expectedRoomCapacity = Number(process.env.EXPECTED_LOBBY_CAPACITY ?? 32);
const expectedGuidesEnabled = process.env.EXPECTED_GUIDES_ENABLED === '1';
const expectedFreeRoamEnabled = process.env.EXPECTED_FREE_ROAM_ENABLED === '1';
const routeAssets = [
  ['sprint-centro-v1', 1_010],
  ['sprint-escalon-v1', 999.61],
  ['sprint-monumento-v1', 1_092.63],
];

async function fetchWithTimeout(path, init = {}) {
  const response = await fetch(new URL(path, baseUrl), {
    ...init,
    signal: AbortSignal.timeout(timeoutMs),
  });
  return response;
}

async function waitForCondition(label, predicate) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`${label} timed out`);
}

async function checkHealth() {
  let apiHealth;
  for (const path of ['/healthz', '/api/healthz']) {
    const response = await fetchWithTimeout(path);
    assert.equal(response.status, 200, `${path} must return 200`);
    if (path === '/api/healthz') apiHealth = await response.json();
  }
  assert.equal(apiHealth?.guides?.enabled, expectedGuidesEnabled);
  assert.equal(apiHealth?.freeRoam?.enabled, expectedFreeRoamEnabled);
}

async function checkPmtilesRange() {
  const response = await fetchWithTimeout('/maps/el-salvador.pmtiles', {
    headers: { Range: 'bytes=0-31' },
  });
  assert.equal(response.status, 206, 'PMTiles byte range must return 206');
  assert.match(response.headers.get('content-range') ?? '', /^bytes 0-31\/\d+$/);
  assert.match(response.headers.get('cache-control') ?? '', /immutable/);
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.equal(bytes.subarray(0, 7).toString('ascii'), 'PMTiles');
}

async function checkV11Assets() {
  for (const [routeId, expectedLength] of routeAssets) {
    const response = await fetchWithTimeout(`/data/${routeId}.geojson`);
    assert.equal(response.status, 200, `${routeId} must be available`);
    assert.match(response.headers.get('cache-control') ?? '', /immutable/);
    const document = await response.json();
    assert.equal(document.type, 'FeatureCollection');
    assert.equal(document.name, routeId);
    assert.equal(document.features?.length, 1);
    const feature = document.features[0];
    assert.equal(feature?.properties?.id, routeId);
    assert.equal(feature?.properties?.lengthMeters, expectedLength);
    assert.equal(feature?.geometry?.type, 'LineString');
    assert.ok(feature?.geometry?.coordinates?.length >= 2);
  }

  for (const name of ['horn.wav', 'checkpoint.wav']) {
    const response = await fetchWithTimeout(`/audio/${name}`);
    assert.equal(response.status, 200, `${name} must be available`);
    assert.match(response.headers.get('cache-control') ?? '', /immutable/);
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.equal(bytes.subarray(0, 4).toString('ascii'), 'RIFF');
    assert.equal(bytes.subarray(8, 12).toString('ascii'), 'WAVE');
    assert.equal(bytes.readUInt16LE(20), 1, `${name} must be PCM`);
    assert.equal(bytes.readUInt16LE(22), 1, `${name} must be mono`);
    assert.equal(bytes.readUInt32LE(24), 22_050, `${name} must use 22050 Hz`);
  }
}

async function checkBundle() {
  const indexResponse = await fetchWithTimeout('/');
  assert.equal(indexResponse.status, 200);
  const csp = indexResponse.headers.get('content-security-policy') ?? '';
  assert.match(csp, /connect-src 'self'/, 'CSP must default connections to the same origin');
  assert.match(csp, /wss:\/\//, 'CSP must permit secure same-host WebSockets');
  const index = await indexResponse.text();
  const scriptPaths = [...index.matchAll(/<script[^>]+src=["']([^"']+)["']/g)].map(
    (match) => match[1],
  );
  assert.ok(scriptPaths.length > 0, 'index.html must reference a JavaScript bundle');

  const forbidden = [
    /\bsk-[A-Za-z0-9_-]{20,}\b/,
    /\bxi-api-key\b/i,
    /\b(?:OPENAI|ELEVENLABS)_API_KEY\b/,
    /\bapi-keys\.txt\b/i,
    /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
  ];
  for (const scriptPath of scriptPaths) {
    const scriptResponse = await fetchWithTimeout(scriptPath);
    assert.equal(scriptResponse.status, 200, `${scriptPath} must be available`);
    const source = await scriptResponse.text();
    for (const pattern of forbidden) {
      assert.doesNotMatch(source, pattern, `${scriptPath} contains a secret-like value`);
    }
  }

  const keyFileResponse = await fetchWithTimeout('/api-keys.txt');
  assert.equal(keyFileResponse.status, 404, 'The local key file must not be served');
}

async function checkSocket() {
  const socket = io(baseUrl.origin, {
    path: '/socket.io',
    transports: ['websocket'],
    reconnection: false,
    timeout: timeoutMs,
  });
  const guest = io(baseUrl.origin, {
    path: '/socket.io',
    transports: ['websocket'],
    reconnection: false,
    timeout: timeoutMs,
  });

  try {
    await Promise.all([socket, guest].map((client) => new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Socket.IO connection timed out')), timeoutMs);
      client.once('connect', () => {
        clearTimeout(timer);
        resolve();
      });
      client.once('connect_error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
    })));
    assert.equal(socket.io.engine.transport.name, 'websocket');
    assert.equal(guest.io.engine.transport.name, 'websocket');

    let latestGuideSnapshot = null;
    let guideGreeting = null;
    let latestFreeRoamDelta = null;
    socket.on('world:snapshot', (snapshot) => {
      if (snapshot.players.some((player) => player.actorType === 'guide')) {
        latestGuideSnapshot = snapshot;
      }
    });
    socket.on('social:signal', (signal) => {
      if (signal.playerId.startsWith('guide:')) guideGreeting = signal;
    });
    socket.on('free-roam:delta', (delta) => {
      if (delta.upsertedPickups.length > 0) latestFreeRoamDelta = delta;
    });
    const joinedPromise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('world:joined timed out')), timeoutMs);
      socket.once('world:joined', (payload) => {
        clearTimeout(timer);
        resolve(payload);
      });
      socket.once('system:error', (error) => {
        clearTimeout(timer);
        reject(new Error(`world:join failed: ${error.code}`));
      });
    });
    socket.emit('world:join', {
      nickname: `Smoke-${Date.now().toString(36).slice(-6)}`,
      body: 'torogoz',
      color: 'cielo',
    });
    const joined = await joinedPromise;
    assert.match(joined.roomCode, /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8}$/);
    assert.equal(joined.roomCapacity, expectedRoomCapacity);
    assert.ok(routeAssets.some(([routeId]) => routeId === joined.race.routeId));
    assert.equal(joined.race.modeId, 'ruta-relampago-v1');
    assert.equal(joined.race.heatCapacity, 12);
    assert.deepEqual(joined.race.queuedPlayerIds, []);
    assert.equal(joined.freeRoam.enabled, expectedFreeRoamEnabled);
    if (expectedFreeRoamEnabled) {
      if (joined.freeRoam.pickups.length === 0) {
        await waitForCondition('free-roam pickup delta', () => latestFreeRoamDelta !== null);
      }
      const freeRoamPickupCount = joined.freeRoam.pickups.length
        || latestFreeRoamDelta.upsertedPickups.length;
      assert.ok(freeRoamPickupCount > 0, 'Racha SV must publish pickups');
      const health = await (await fetchWithTimeout('/api/healthz')).json();
      assert.ok(health.freeRoam.pickups > 0);
    }
    const joinedHumanCount = joined.players.filter((player) => player.actorType === 'human').length;
    if (expectedGuidesEnabled && joinedHumanCount < 4) {
      socket.emit('client:metric', { name: 'map-ready', bucket: '<1s', device: 'desktop' });
      await waitForCondition('guide snapshot', () => latestGuideSnapshot !== null);
      await waitForCondition('guide greeting', () => guideGreeting !== null);
      assert.ok(latestGuideSnapshot.players.some((player) => player.actorType === 'guide'));
      assert.deepEqual(guideGreeting.action, { kind: 'quick-message', messageId: 'hello' });
      const health = await (await fetchWithTimeout('/api/healthz')).json();
      assert.ok(health.guides.active >= 1);
      assert.ok(health.players >= joinedHumanCount);
    }

    const guestJoinedPromise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('invited world:joined timed out')), timeoutMs);
      guest.once('world:joined', (payload) => {
        clearTimeout(timer);
        resolve(payload);
      });
      guest.once('system:error', (error) => {
        clearTimeout(timer);
        reject(new Error(`invited world:join failed: ${error.code}`));
      });
    });
    guest.emit('world:join', {
      nickname: `Guest-${Date.now().toString(36).slice(-6)}`,
      body: 'volcan-gt',
      color: 'magma',
      roomCode: joined.roomCode,
    });
    const guestJoined = await guestJoinedPromise;
    assert.equal(guestJoined.roomCode, joined.roomCode);

    const socialPromise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('social:signal timed out')), timeoutMs);
      const listener = (payload) => {
        if (payload.playerId !== joined.selfId) return;
        clearTimeout(timer);
        guest.off('social:signal', listener);
        resolve(payload);
      };
      guest.on('social:signal', listener);
    });
    socket.emit('social:action', { kind: 'quick-message', messageId: 'hello' });
    const signal = await socialPromise;
    assert.equal(signal.playerId, joined.selfId);
    assert.deepEqual(signal.action, { kind: 'quick-message', messageId: 'hello' });
    assert.ok(signal.expiresAt > signal.serverTime);

    const runningPromise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('race did not start after countdown')), timeoutMs);
      socket.on('race:state', (state) => {
        if (state.status !== 'running') return;
        clearTimeout(timer);
        resolve(state);
      });
    });
    socket.emit('race:join');
    guest.emit('race:join');
    const running = await runningPromise;
    assert.equal(running.routeId, joined.race.routeId);
    assert.equal(running.participants.length, 2);
    assert.ok(running.subscribedPlayerIds.includes(joined.selfId));
    assert.ok(running.subscribedPlayerIds.includes(guestJoined.selfId));
  } finally {
    guest.disconnect();
    socket.disconnect();
  }
}

await checkHealth();
await checkPmtilesRange();
await checkV11Assets();
await checkBundle();
await checkSocket();

process.stdout.write(`Docker smoke passed for ${baseUrl.origin}.\n`);
