import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = process.cwd();
const dataDirectory = resolve(root, 'public/data');
const audioDirectory = resolve(root, 'public/audio');
const compiledWorldPath = resolve(root, 'server-dist/shared/world.js');
const earthRadiusMeters = 6_371_000;

function invariant(condition, message) {
  if (!condition) throw new Error(message);
}

function radians(value) {
  return (value * Math.PI) / 180;
}

function distanceMeters(left, right) {
  const latitudeDelta = radians(right[1] - left[1]);
  const longitudeDelta = radians(right[0] - left[0]);
  const value =
    Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(radians(left[1])) *
      Math.cos(radians(right[1])) *
      Math.sin(longitudeDelta / 2) ** 2;
  return earthRadiusMeters * 2 * Math.asin(Math.sqrt(value));
}

function projectToLocalMeters(coordinate, referenceLatitude) {
  return [
    earthRadiusMeters * radians(coordinate[0]) * Math.cos(radians(referenceLatitude)),
    earthRadiusMeters * radians(coordinate[1]),
  ];
}

function distanceToSegmentMeters(point, start, end) {
  const referenceLatitude = (point[1] + start[1] + end[1]) / 3;
  const p = projectToLocalMeters(point, referenceLatitude);
  const a = projectToLocalMeters(start, referenceLatitude);
  const b = projectToLocalMeters(end, referenceLatitude);
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lengthSquared = dx * dx + dy * dy;
  if (lengthSquared === 0) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  const amount = Math.min(
    1,
    Math.max(0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lengthSquared),
  );
  return Math.hypot(p[0] - (a[0] + amount * dx), p[1] - (a[1] + amount * dy));
}

function distanceToLineMeters(point, coordinates) {
  let minimum = Number.POSITIVE_INFINITY;
  for (let index = 1; index < coordinates.length; index += 1) {
    minimum = Math.min(
      minimum,
      distanceToSegmentMeters(point, coordinates[index - 1], coordinates[index]),
    );
  }
  return minimum;
}

function lineLengthMeters(coordinates) {
  let total = 0;
  for (let index = 1; index < coordinates.length; index += 1) {
    total += distanceMeters(coordinates[index - 1], coordinates[index]);
  }
  return total;
}

function validateCoordinate(coordinate, bounds, label) {
  invariant(
    Array.isArray(coordinate) &&
      coordinate.length === 2 &&
      coordinate.every(Number.isFinite),
    `${label} must be a finite [longitude, latitude] pair.`,
  );
  const [[minimumLongitude, minimumLatitude], [maximumLongitude, maximumLatitude]] = bounds;
  invariant(
    coordinate[0] >= minimumLongitude &&
      coordinate[0] <= maximumLongitude &&
      coordinate[1] >= minimumLatitude &&
      coordinate[1] <= maximumLatitude,
    `${label} falls outside MAP_BOUNDS.`,
  );
}

async function loadWorldCatalog() {
  try {
    const url = `${pathToFileURL(compiledWorldPath).href}?asset-check=${Date.now()}`;
    return await import(url);
  } catch (error) {
    throw new Error(
      `Compile the server before checking static assets (${compiledWorldPath}): ${error.message}`,
    );
  }
}

async function validateRoutes(world) {
  const routes = world.RACE_ROUTES;
  invariant(Array.isArray(routes) && routes.length > 0, 'RACE_ROUTES must be a non-empty array.');
  invariant(Array.isArray(world.MAP_BOUNDS), 'MAP_BOUNDS must be exported by shared/world.ts.');

  const routeIds = routes.map((route) => route.id);
  invariant(new Set(routeIds).size === routeIds.length, 'RACE_ROUTES contains duplicate ids.');
  const files = (await readdir(dataDirectory))
    .filter((name) => /^sprint-[a-z0-9-]+\.geojson$/.test(name))
    .sort();
  const expectedFiles = routeIds.map((id) => `${id}.geojson`).sort();
  invariant(
    JSON.stringify(files) === JSON.stringify(expectedFiles),
    `Race GeoJSON set differs from RACE_ROUTES. Expected ${expectedFiles.join(', ')}; found ${files.join(', ')}.`,
  );

  for (const route of routes) {
    invariant(/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(route.id), `Invalid route id: ${route.id}.`);
    invariant(typeof route.name === 'string' && route.name.length > 0, `${route.id} needs a name.`);
    invariant(Number.isFinite(route.lengthMeters) && route.lengthMeters > 0, `${route.id} has an invalid length.`);
    invariant(Array.isArray(route.gates) && route.gates.length >= 2, `${route.id} needs at least two gates.`);

    const path = resolve(dataDirectory, `${route.id}.geojson`);
    const document = JSON.parse(await readFile(path, 'utf8'));
    invariant(document.type === 'FeatureCollection', `${route.id} must be a FeatureCollection.`);
    invariant(document.name === route.id, `${route.id} FeatureCollection name must match its id.`);
    invariant(document.features?.length === 1, `${route.id} must contain exactly one feature.`);
    const feature = document.features[0];
    invariant(feature?.type === 'Feature', `${route.id} has an invalid feature.`);
    invariant(feature.geometry?.type === 'LineString', `${route.id} must use a LineString.`);
    const coordinates = feature.geometry.coordinates;
    invariant(Array.isArray(coordinates) && coordinates.length >= 2, `${route.id} has no route geometry.`);
    coordinates.forEach((coordinate, index) =>
      validateCoordinate(coordinate, world.MAP_BOUNDS, `${route.id} coordinate ${index}`),
    );

    const properties = feature.properties ?? {};
    invariant(properties.id === route.id, `${route.id} feature id differs from the catalog.`);
    invariant(
      properties.name === route.name || properties.name === `Sprint ${route.name}`,
      `${route.id} feature name differs from the catalog.`,
    );
    invariant(
      Math.abs(properties.lengthMeters - route.lengthMeters) <= 0.01,
      `${route.id} declared length differs from RACE_ROUTES.`,
    );
    invariant(
      Array.isArray(properties.sourceEdgeIds) && properties.sourceEdgeIds.length > 0,
      `${route.id} must preserve sourceEdgeIds provenance.`,
    );
    invariant(
      properties.sourceEdgeIds.every((value) => Number.isInteger(value) && value > 0) &&
        new Set(properties.sourceEdgeIds).size === properties.sourceEdgeIds.length,
      `${route.id} sourceEdgeIds must be unique positive integers.`,
    );

    const measuredLength = lineLengthMeters(coordinates);
    invariant(
      Math.abs(measuredLength - route.lengthMeters) <= 1,
      `${route.id} geometry measures ${measuredLength.toFixed(2)} m; catalog declares ${route.lengthMeters} m.`,
    );
    for (const [index, gate] of route.gates.entries()) {
      validateCoordinate(gate.center, world.MAP_BOUNDS, `${route.id} gate ${index}`);
      invariant(gate.index === index, `${route.id} gate indices must be contiguous from zero.`);
      invariant(gate.radiusMeters > 0, `${route.id} gate ${index} needs a positive radius.`);
      const offset = distanceToLineMeters(gate.center, coordinates);
      invariant(offset <= 3, `${route.id} gate ${index} is ${offset.toFixed(2)} m from its GeoJSON line.`);
    }
  }

  return routes.length;
}

async function validateAudio(name, expectedHash) {
  const buffer = await readFile(resolve(audioDirectory, name));
  invariant(buffer.length >= 44 && buffer.length <= 32 * 1024, `${name} must be a small WAV file.`);
  invariant(buffer.toString('ascii', 0, 4) === 'RIFF', `${name} has no RIFF header.`);
  invariant(buffer.toString('ascii', 8, 12) === 'WAVE', `${name} has no WAVE header.`);
  invariant(buffer.toString('ascii', 12, 16) === 'fmt ', `${name} has an unexpected WAV layout.`);
  invariant(buffer.readUInt16LE(20) === 1, `${name} must be PCM.`);
  invariant(buffer.readUInt16LE(22) === 1, `${name} must be mono.`);
  invariant(buffer.readUInt32LE(24) === 22_050, `${name} must use a 22050 Hz sample rate.`);
  invariant(buffer.readUInt16LE(34) === 16, `${name} must use 16-bit samples.`);
  invariant(buffer.toString('ascii', 36, 40) === 'data', `${name} has no PCM data chunk.`);
  invariant(buffer.readUInt32LE(40) === buffer.length - 44, `${name} has an invalid data length.`);
  const hash = createHash('sha256').update(buffer).digest('hex');
  invariant(hash === expectedHash, `${name} differs from its deterministic generated asset.`);
}

try {
  const world = await loadWorldCatalog();
  const routeCount = await validateRoutes(world);
  await validateAudio('horn.wav', 'd5c49d03ac15df638bfde556a800965488e1f008f33436e4a891b1bfbfffd45c');
  await validateAudio('checkpoint.wav', 'ddbd127be5b100711643795ac26c481c430805c6111118244eedb80d573c07dd');
  process.stdout.write(`Static asset check passed: ${routeCount} routes and 2 deterministic WAV signals.\n`);
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
