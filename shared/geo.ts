const EARTH_RADIUS_METERS = 6_371_000;

export function toRadians(value: number): number {
  return (value * Math.PI) / 180;
}

export function distanceMeters(a: [number, number], b: [number, number]): number {
  const lat1 = toRadians(a[1]);
  const lat2 = toRadians(b[1]);
  const deltaLat = lat2 - lat1;
  const deltaLon = toRadians(b[0] - a[0]);
  const sinLat = Math.sin(deltaLat / 2);
  const sinLon = Math.sin(deltaLon / 2);
  const h = sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLon * sinLon;
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function moveCoordinate(
  origin: [number, number],
  headingDegrees: number,
  distance: number,
): [number, number] {
  const angularDistance = distance / EARTH_RADIUS_METERS;
  const bearing = toRadians(headingDegrees);
  const lat1 = toRadians(origin[1]);
  const lon1 = toRadians(origin[0]);
  const lat2 = Math.asin(
    Math.sin(lat1) * Math.cos(angularDistance) +
      Math.cos(lat1) * Math.sin(angularDistance) * Math.cos(bearing),
  );
  const lon2 =
    lon1 +
    Math.atan2(
      Math.sin(bearing) * Math.sin(angularDistance) * Math.cos(lat1),
      Math.cos(angularDistance) - Math.sin(lat1) * Math.sin(lat2),
    );
  return [((lon2 * 180) / Math.PI + 540) % 360 - 180, (lat2 * 180) / Math.PI];
}

export function isWithinWorld(longitude: number, latitude: number): boolean {
  return (
    Number.isFinite(longitude) &&
    Number.isFinite(latitude) &&
    longitude >= -90.2 &&
    longitude <= -87.6 &&
    latitude >= 13.05 &&
    latitude <= 14.55
  );
}

export function normalizeHeading(value: number): number {
  return ((value % 360) + 360) % 360;
}
