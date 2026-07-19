import assert from 'node:assert/strict';
import { io } from 'socket.io-client';

const deployUrl = new URL(process.env.DEPLOY_URL ?? 'https://invalid.local');
const timeoutMs = Number(process.env.SMOKE_TIMEOUT_MS ?? 15_000);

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
  process.stdout.write(`WSS smoke passed for ${deployUrl.origin}.\n`);
} finally {
  socket.disconnect();
}

