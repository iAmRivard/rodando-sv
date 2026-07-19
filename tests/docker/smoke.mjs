import assert from 'node:assert/strict';
import { io } from 'socket.io-client';

const baseUrl = new URL(process.env.BASE_URL ?? 'http://127.0.0.1');
const timeoutMs = Number(process.env.SMOKE_TIMEOUT_MS ?? 10_000);

async function fetchWithTimeout(path, init = {}) {
  const response = await fetch(new URL(path, baseUrl), {
    ...init,
    signal: AbortSignal.timeout(timeoutMs),
  });
  return response;
}

async function checkHealth() {
  for (const path of ['/healthz', '/api/healthz']) {
    const response = await fetchWithTimeout(path);
    assert.equal(response.status, 200, `${path} must return 200`);
  }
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

  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Socket.IO connection timed out')), timeoutMs);
      socket.once('connect', () => {
        clearTimeout(timer);
        resolve();
      });
      socket.once('connect_error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
    });
    assert.equal(socket.io.engine.transport.name, 'websocket');
  } finally {
    socket.disconnect();
  }
}

await checkHealth();
await checkPmtilesRange();
await checkBundle();
await checkSocket();

process.stdout.write(`Docker smoke passed for ${baseUrl.origin}.\n`);
