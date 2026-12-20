/**
 * Timetable interpolation for PostAuto trips.
 *
 * The national feeds publish stop times and delays, not vehicle GPS.
 * A position from this module is an estimate between two stops.
 */

export const POSTAUTO_OPERATORS = Object.freeze(['PAG', 'PAG/BCS']);

export function isPostAutoOperator(operator) {
  return POSTAUTO_OPERATORS.includes(String(operator || '').trim());
}

function parseTime(value) {
  if (typeof value !== 'string' || !value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/** Prefer the realtime prognosis; otherwise shift the timetable by the delay. */
export function checkpointTime(stop, kind) {
  const prognosis = parseTime(stop?.prognosis?.[kind]);
  if (prognosis != null) return prognosis;
  const scheduled = parseTime(stop?.[kind]);
  if (scheduled == null) return null;
  const delay = Number(stop?.delay);
  return scheduled + (Number.isFinite(delay) ? delay * 60_000 : 0);
}

function coord(stop) {
  const point = stop?.station?.coordinate || stop?.location?.coordinate;
  const lat = Number(point?.x);
  const lon = Number(point?.y);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  return { lat, lon };
}

export function simplifyPassList(passList) {
  const stops = [];
  for (const stop of passList || []) {
    const point = coord(stop);
    if (!point) continue;
    stops.push({
      name: String(stop?.station?.name || stop?.location?.name || ''),
      lat: point.lat,
      lon: point.lon,
      arrivalMs: checkpointTime(stop, 'arrival'),
      departureMs: checkpointTime(stop, 'departure'),
      delayMin: Number.isFinite(Number(stop?.delay)) ? Number(stop.delay) : null,
    });
  }
  return stops;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

export function headingDegrees(from, to) {
  const dLon = ((to.lon - from.lon) * Math.PI) / 180;
  const lat1 = (from.lat * Math.PI) / 180;
  const lat2 = (to.lat * Math.PI) / 180;
  const y = Math.sin(dLon) * Math.cos(lat2);
  const x =
    Math.cos(lat1) * Math.sin(lat2) -
    Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

/**
 * Estimate where a trip is at `nowMs`.
 * Returns null when the trip has not started, has finished, or lacks times.
 */
export function estimateAlongStops(stops, nowMs) {
  if (!Array.isArray(stops) || stops.length < 2 || !Number.isFinite(nowMs))
    return null;
  const start = stops[0].departureMs ?? stops[0].arrivalMs;
  const end = stops[stops.length - 1].arrivalMs ?? stops[stops.length - 1].departureMs;
  if (start == null || end == null || nowMs < start || nowMs > end) return null;

  for (let i = 0; i < stops.length - 1; i++) {
    const from = stops[i];
    const to = stops[i + 1];
    const leave = from.departureMs ?? from.arrivalMs;
    const arrive = to.arrivalMs ?? to.departureMs;
    if (leave == null || arrive == null) continue;
    if (nowMs < leave) {
      return {
        lat: from.lat,
        lon: from.lon,
        heading: headingDegrees(from, to),
        previousStop: from.name,
        nextStop: to.name,
        delayMin: from.delayMin,
        phase: 'at-stop',
      };
    }
    if (nowMs <= arrive) {
      const span = Math.max(arrive - leave, 1);
      const t = Math.min(1, Math.max(0, (nowMs - leave) / span));
      return {
        lat: lerp(from.lat, to.lat, t),
        lon: lerp(from.lon, to.lon, t),
        heading: headingDegrees(from, to),
        previousStop: from.name,
        nextStop: to.name,
        delayMin: to.delayMin ?? from.delayMin,
        phase: 'between-stops',
      };
    }
  }
  const last = stops[stops.length - 1];
  return {
    lat: last.lat,
    lon: last.lon,
    heading: 0,
    previousStop: last.name,
    nextStop: last.name,
    delayMin: last.delayMin,
    phase: 'arrived',
  };
}

export function estimateTrip(trip, nowMs) {
  if (!trip || trip.cancelled === true) return null;
  if (!isPostAutoOperator(trip.operator)) return null;
  const stops = simplifyPassList(trip.passList);
  const place = estimateAlongStops(stops, nowMs);
  if (!place) return null;
  const id = String(trip?.trip?.id || trip?.name || '');
  if (!id) return null;
  return {
    id,
    line: String(trip.number || trip.name || ''),
    to: String(trip.to || ''),
    operator: String(trip.operator || ''),
    positionSource: 'schedule',
    stops,
    ...place,
  };
}
