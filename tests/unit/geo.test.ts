import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { distanceMeters, isWithinWorld, moveCoordinate, normalizeHeading } from '../../shared/geo.js';

describe('geografía del mundo', () => {
  it('mueve un vehículo un metro geográfico por cada metro simulado', () => {
    const origin: [number, number] = [-89.1908911, 13.6962937];
    const destination = moveCoordinate(origin, 90, 26);

    expect(distanceMeters(origin, destination)).toBeCloseTo(26, 5);
    expect(destination[0]).toBeGreaterThan(origin[0]);
  });

  it('acepta El Salvador y rechaza coordenadas fuera del mundo', () => {
    expect(isWithinWorld(-89.19, 13.7)).toBe(true);
    expect(isWithinWorld(-87.84, 13.98)).toBe(true);
    expect(isWithinWorld(-91, 13.7)).toBe(false);
    expect(isWithinWorld(Number.NaN, 13.7)).toBe(false);
  });

  it('normaliza cualquier dirección al intervalo de 0 a 360', () => {
    expect(normalizeHeading(-10)).toBe(350);
    expect(normalizeHeading(725)).toBe(5);
  });
});

describe('recorrido sprint-centro-v1', () => {
  it('contiene únicamente la geometría reducida del sprint de 1,010 metros', async () => {
    const raw = await readFile(new URL('../../public/data/sprint-centro-v1.geojson', import.meta.url), 'utf8');
    const collection = JSON.parse(raw) as {
      features: Array<{
        properties: { lengthMeters: number; sourceEdgeIds: number[] };
        geometry: { coordinates: Array<[number, number]> };
      }>;
    };
    const feature = collection.features[0];
    const measured = feature.geometry.coordinates
      .slice(1)
      .reduce(
        (sum, coordinate, index) =>
          sum + distanceMeters(feature.geometry.coordinates[index], coordinate),
        0,
      );

    expect(collection.features).toHaveLength(1);
    expect(feature.properties.lengthMeters).toBe(1_010);
    expect(feature.properties.sourceEdgeIds).toHaveLength(15);
    expect(measured).toBeGreaterThan(980);
    expect(measured).toBeLessThan(1_040);
  });
});
