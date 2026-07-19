import { gzipSync } from 'node:zlib';
import { readFile } from 'node:fs/promises';
import { extname, relative, resolve, sep } from 'node:path';

const dist = resolve(process.cwd(), process.argv[2] ?? 'dist');
const maximumTransferBytes = Number(process.env.SHELL_BUDGET_GZIP_BYTES ?? 200 * 1024);
const indexPath = resolve(dist, 'index.html');
const virtualOrigin = 'https://bundle.local';

function publicPathFrom(reference, parent = '/index.html') {
  return new URL(reference, `${virtualOrigin}${parent}`).pathname;
}

function localPathFrom(publicPath) {
  const localPath = resolve(dist, publicPath.replace(/^\//, ''));
  const pathWithinDist = relative(dist, localPath);
  if (pathWithinDist.startsWith(`..${sep}`) || pathWithinDist === '..') {
    throw new Error(`Asset escapes dist: ${publicPath}`);
  }
  return localPath;
}

function transferSize(content, publicPath) {
  const extension = extname(publicPath).toLowerCase();
  return extension === '.woff2' || extension === '.woff'
    ? content.byteLength
    : gzipSync(content, { level: 9 }).byteLength;
}

try {
  const index = await readFile(indexPath, 'utf8');
  const queue = [
    ...[...index.matchAll(/<script[^>]+src=["']([^"']+)["']/g)].map((match) =>
      publicPathFrom(match[1]),
    ),
    ...[...index.matchAll(/<link[^>]+rel=["']stylesheet["'][^>]+href=["']([^"']+)["']/g)].map(
      (match) => publicPathFrom(match[1]),
    ),
    ...[...index.matchAll(/<link[^>]+rel=["']modulepreload["'][^>]+href=["']([^"']+)["']/g)].map(
      (match) => publicPathFrom(match[1]),
    ),
  ].filter((publicPath) => !publicPath.includes('map-engine'));

  if (queue.length === 0) throw new Error('No initial JavaScript or CSS assets found in index.html.');

  const visited = new Set();
  const sizes = [{ publicPath: '/index.html', transferBytes: gzipSync(index).byteLength }];
  while (queue.length > 0) {
    const publicPath = queue.shift();
    if (!publicPath || visited.has(publicPath)) continue;
    visited.add(publicPath);
    const content = await readFile(localPathFrom(publicPath));
    sizes.push({ publicPath, transferBytes: transferSize(content, publicPath) });

    if (extname(publicPath).toLowerCase() === '.css') {
      const css = content.toString('utf8');
      for (const match of css.matchAll(/url\(["']?([^"')]+)["']?\)/g)) {
        const assetPath = publicPathFrom(match[1], publicPath);
        if (/\.woff2?$/i.test(assetPath)) queue.push(assetPath);
      }
    }
  }

  const total = sizes.reduce((sum, entry) => sum + entry.transferBytes, 0);
  if (total > maximumTransferBytes) {
    const details = sizes
      .map(({ publicPath, transferBytes }) => `${publicPath}: ${transferBytes} B transfer`)
      .join('\n');
    throw new Error(
      `Initial shell is ${total} B transferred; budget is ${maximumTransferBytes} B.\n${details}`,
    );
  }

  process.stdout.write(
    `Initial shell budget passed: ${total} B of ${maximumTransferBytes} B (${sizes.length - 1} assets, MapLibre excluded).\n`,
  );
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
