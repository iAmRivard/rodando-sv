import { open } from 'node:fs/promises';
import { resolve } from 'node:path';

const mapPath = resolve(process.cwd(), 'public/maps/el-salvador.pmtiles');
const lfsSignature = 'version https://git-lfs.github.com/spec/v1';
const minimumExpectedBytes = 1_000_000;

let file;
try {
  file = await open(mapPath, 'r');
  const stats = await file.stat();
  const header = Buffer.alloc(256);
  const { bytesRead } = await file.read(header, 0, header.length, 0);
  const prefix = header.subarray(0, bytesRead);
  const prefixText = prefix.toString('utf8');

  if (prefixText.startsWith(lfsSignature) || prefixText.includes('oid sha256:')) {
    throw new Error(
      'public/maps/el-salvador.pmtiles is a Git LFS pointer. Run `git lfs pull` before building.',
    );
  }

  if (stats.size < minimumExpectedBytes) {
    throw new Error(
      `public/maps/el-salvador.pmtiles is unexpectedly small (${stats.size} bytes).`,
    );
  }

  if (prefix.subarray(0, 7).toString('ascii') !== 'PMTiles') {
    throw new Error('public/maps/el-salvador.pmtiles does not have a valid PMTiles header.');
  }

  process.stdout.write(`PMTiles verified: ${stats.size.toLocaleString('en-US')} bytes.\n`);
} catch (error) {
  process.stderr.write(`PMTiles verification failed: ${error.message}\n`);
  process.exitCode = 1;
} finally {
  await file?.close();
}

