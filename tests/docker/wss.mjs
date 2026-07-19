import assert from 'node:assert/strict';
import { io } from 'socket.io-client';

const deployUrl = new URL(process.env.DEPLOY_URL ?? 'https://invalid.local');
const timeoutMs = Number(process.env.SMOKE_TIMEOUT_MS ?? 15_000);
const runFeatureSmoke = process.env.SMOKE_FEATURES === '1';
const expectedRoomCapacity = Number(process.env.EXPECTED_LOBBY_CAPACITY ?? 32);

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

    const signalPromise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Secure social:signal timed out')), timeoutMs);
      socket.once('social:signal', (payload) => {
        clearTimeout(timer);
        resolve(payload);
      });
    });
    socket.emit('social:action', { kind: 'quick-message', messageId: 'hello' });
    const signal = await signalPromise;
    assert.equal(signal.playerId, joined.selfId);
    assert.deepEqual(signal.action, { kind: 'quick-message', messageId: 'hello' });
  }

  process.stdout.write(
    `WSS smoke passed for ${deployUrl.origin}${runFeatureSmoke ? ' with v1.2 feature checks' : ''}.\n`,
  );
} finally {
  socket.disconnect();
}
