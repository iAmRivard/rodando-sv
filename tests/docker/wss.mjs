import assert from 'node:assert/strict';
import { io } from 'socket.io-client';

const deployUrl = new URL(process.env.DEPLOY_URL ?? 'https://invalid.local');
const timeoutMs = Number(process.env.SMOKE_TIMEOUT_MS ?? 15_000);
const runFeatureSmoke = process.env.SMOKE_FEATURES === '1';
const expectedRoomCapacity = Number(process.env.EXPECTED_LOBBY_CAPACITY ?? 32);
const expectedGuidesEnabled = process.env.EXPECTED_GUIDES_ENABLED === '1';
const expectedFreeRoamEnabled = process.env.EXPECTED_FREE_ROAM_ENABLED === '1';

async function waitForCondition(label, predicate) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`${label} timed out`);
}

assert.equal(
  deployUrl.protocol,
  'https:',
  'DEPLOY_URL must use HTTPS so this smoke verifies a secure WSS connection.',
);
assert.notEqual(deployUrl.hostname, 'invalid.local', 'Set DEPLOY_URL to the deployed Dokploy origin.');

const socket = io(deployUrl.origin, {
  path: '/socket.io',
  transports: ['websocket'],
  reconnection: false,
  timeout: timeoutMs,
});

try {
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Secure Socket.IO connection timed out')), timeoutMs);
    socket.once('connect', () => {
      clearTimeout(timer);
      resolve();
    });
    socket.once('connect_error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
  assert.equal(socket.io.uri.startsWith('https://'), true);
  assert.equal(socket.io.engine.transport.name, 'websocket');

  if (runFeatureSmoke) {
    let latestGuideSnapshot = null;
    let guideGreeting = null;
    socket.on('world:snapshot', (snapshot) => {
      if (snapshot.players.some((player) => player.actorType === 'guide')) {
        latestGuideSnapshot = snapshot;
      }
    });
    socket.on('social:signal', (signal) => {
      if (signal.playerId.startsWith('guide:')) guideGreeting = signal;
    });
    const joinedPromise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Secure world:join timed out')), timeoutMs);
      socket.once('world:joined', (payload) => {
        clearTimeout(timer);
        resolve(payload);
      });
      socket.once('system:error', (error) => {
        clearTimeout(timer);
        reject(new Error(`Secure world:join failed: ${error.code}`));
      });
    });
    socket.emit('world:join', {
      nickname: `WSS-${Date.now().toString(36).slice(-7)}`,
      body: 'torogoz',
      color: 'cielo',
    });
    const joined = await joinedPromise;
    assert.match(joined.roomCode, /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8}$/);
    assert.equal(joined.roomCapacity, expectedRoomCapacity);
    assert.equal(joined.race.modeId, 'ruta-relampago-v1');
    assert.match(joined.race.routeId, /^sprint-(?:centro|escalon|monumento)-v1$/);
    assert.equal(joined.freeRoam.enabled, expectedFreeRoamEnabled);
    const joinedHumanCount = joined.players.filter((player) => player.actorType === 'human').length;
    if (expectedGuidesEnabled && joinedHumanCount < 4) {
      socket.emit('client:metric', { name: 'map-ready', bucket: '<1s', device: 'desktop' });
      await waitForCondition('Secure guide snapshot', () => latestGuideSnapshot !== null);
      await waitForCondition('Secure guide greeting', () => guideGreeting !== null);
      assert.ok(latestGuideSnapshot.players.some((player) => player.actorType === 'guide'));
      assert.deepEqual(guideGreeting.action, { kind: 'quick-message', messageId: 'hello' });
    }

    const signalPromise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Secure social:signal timed out')), timeoutMs);
      const listener = (payload) => {
        if (payload.playerId !== joined.selfId) return;
        clearTimeout(timer);
        socket.off('social:signal', listener);
        resolve(payload);
      };
      socket.on('social:signal', listener);
    });
    socket.emit('social:action', { kind: 'quick-message', messageId: 'hello' });
    const signal = await signalPromise;
    assert.equal(signal.playerId, joined.selfId);
    assert.deepEqual(signal.action, { kind: 'quick-message', messageId: 'hello' });
  }

  process.stdout.write(
    `WSS smoke passed for ${deployUrl.origin}${runFeatureSmoke ? ' with feature checks' : ''}.\n`,
  );
} finally {
  socket.disconnect();
}
