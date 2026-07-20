import { spawn } from 'node:child_process';
import process from 'node:process';

const realtimePort = process.env.PLAYWRIGHT_REALTIME_PORT ?? '3100';
const webPort = process.env.PLAYWRIGHT_WEB_PORT ?? '5173';
const localBaseUrl = `http://127.0.0.1:${webPort}`;
const externalBaseUrl = process.env.PLAYWRIGHT_BASE_URL;
const children = [];

function start(commandArgs, env) {
  const child = spawn(process.execPath, commandArgs, {
    cwd: process.cwd(),
    env,
    stdio: 'inherit',
    windowsHide: true,
  });
  children.push(child);
  return child;
}

async function waitForUrl(url, child, label) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`${label} exited before becoming ready (code ${child.exitCode}).`);
    }
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1_000) });
      if (response.ok) return;
    } catch {
      // The process is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`${label} did not become ready at ${url}.`);
}

async function stop(child) {
  if (!child || child.exitCode !== null || child.pid === undefined) return;
  child.kill('SIGTERM');
  await Promise.race([
    new Promise((resolve) => child.once('exit', resolve)),
    new Promise((resolve) => setTimeout(resolve, 2_000)),
  ]);
  if (child.exitCode === null) child.kill('SIGKILL');
  child.unref();
}

async function runPlaywright(
  baseUrl,
  args = process.argv.slice(2),
  environment = {},
) {
  const cli = start(
    ['node_modules/@playwright/test/cli.js', 'test', ...args],
    { ...process.env, ...environment, PLAYWRIGHT_BASE_URL: baseUrl },
  );
  return new Promise((resolve, reject) => {
    cli.once('error', reject);
    cli.once('exit', (code, signal) => {
      if (signal) reject(new Error(`Playwright exited from signal ${signal}.`));
      else resolve(code ?? 1);
    });
  });
}

let exitCode = 1;
try {
  if (externalBaseUrl) {
    exitCode = await runPlaywright(externalBaseUrl);
  } else {
    const serverEnv = {
      ...process.env,
      GUIDES_ENABLED: process.env.GUIDES_ENABLED ?? 'false',
      FREE_ROAM_COLLECTIBLES_ENABLED:
        process.env.FREE_ROAM_COLLECTIBLES_ENABLED ?? 'true',
      PORT: realtimePort,
      REALTIME_PROXY_TARGET: `http://127.0.0.1:${realtimePort}`,
    };
    const realtime = start(['--import', 'tsx', 'server/index.ts'], serverEnv);
    await waitForUrl(
      `http://127.0.0.1:${realtimePort}/api/healthz`,
      realtime,
      'Realtime test server',
    );
    const web = start(
      ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', webPort],
      serverEnv,
    );
    await waitForUrl(localBaseUrl, web, 'Vite test server');
    exitCode = await runPlaywright(
      localBaseUrl,
      process.argv.slice(2),
      { FREE_ROAM_EXPECT_DISABLED: 'false' },
    );

    if (exitCode === 0 && process.argv.slice(2).length === 0) {
      const disabledRealtimePort = process.env.PLAYWRIGHT_DISABLED_REALTIME_PORT
        ?? String(Number(realtimePort) + 1);
      const disabledWebPort = process.env.PLAYWRIGHT_DISABLED_WEB_PORT
        ?? String(Number(webPort) + 1);
      const disabledBaseUrl = `http://127.0.0.1:${disabledWebPort}`;
      const disabledEnv = {
        ...serverEnv,
        GUIDES_ENABLED: 'false',
        FREE_ROAM_COLLECTIBLES_ENABLED: 'false',
        PORT: disabledRealtimePort,
        REALTIME_PROXY_TARGET: `http://127.0.0.1:${disabledRealtimePort}`,
      };
      const disabledRealtime = start(
        ['--import', 'tsx', 'server/index.ts'],
        disabledEnv,
      );
      await waitForUrl(
        `http://127.0.0.1:${disabledRealtimePort}/api/healthz`,
        disabledRealtime,
        'Feature-disabled realtime test server',
      );
      const disabledWeb = start(
        ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', disabledWebPort],
        disabledEnv,
      );
      await waitForUrl(disabledBaseUrl, disabledWeb, 'Feature-disabled Vite test server');
      exitCode = await runPlaywright(
        disabledBaseUrl,
        ['--project=mobile-chromium', '--grep', '@free-roam-off'],
        { FREE_ROAM_EXPECT_DISABLED: 'true' },
      );
    }
  }
} finally {
  for (const child of children.reverse()) await stop(child);
}

process.exitCode = exitCode;
