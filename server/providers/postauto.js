import {
  estimateTrip,
  isPostAutoOperator,
} from '../../src/layers/postauto/estimate.js';

const API = 'https://transport.opendata.ch/v1';
const USER_AGENT = 'gods-eye-view-local';
const LOOKBACK_MS = 100 * 60_000;
const CACHE_MS = 30_000;
const MAX_STATIONS = 10;
const MAX_TRIPS = 36;
const FETCH_TIMEOUT_MS = 12_000;

const cache = new Map();

function envEnabled() {
  return process.env.POSTAUTO_ENABLED !== '0';
}

function inSwitzerland(lat, lon) {
  return lat >= 45.7 && lat <= 47.9 && lon >= 5.8 && lon <= 10.6;
}

function zurichStamp(ms) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Zurich',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(ms));
  const get = (type) => parts.find((part) => part.type === type)?.value;
  return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}`;
}

async function getJson(url) {
  const response = await fetch(url, {
    headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
    redirect: 'follow',
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`upstream HTTP ${response.status}`);
  return response.json();
}

async function mapPool(items, limit, worker) {
  const out = new Array(items.length);
  let next = 0;
  async function run() {
    while (next < items.length) {
      const index = next++;
      out[index] = await worker(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return out;
}

async function stationsNear(lat, lon) {
  const offsets = [
    [0, 0],
    [0.05, 0],
    [-0.05, 0],
    [0, 0.07],
    [0, -0.07],
  ];
  const pages = await mapPool(offsets, 3, async ([dLat, dLon]) => {
    const url = `${API}/locations?x=${lat + dLat}&y=${lon + dLon}&type=station`;
    const body = await getJson(url);
    return Array.isArray(body?.stations) ? body.stations : [];
  });
  const seen = new Set();
  const stations = [];
  for (const station of pages.flat()) {
    const id = String(station?.id || '');
    if (!id || seen.has(id)) continue;
    seen.add(id);
    stations.push(station);
    if (stations.length >= MAX_STATIONS) break;
  }
  return stations;
}

async function tripsNear(stations, nowMs) {
  const stamp = zurichStamp(nowMs - LOOKBACK_MS);
  const boards = await mapPool(stations, 3, async (station) => {
    const url =
      `${API}/stationboard?id=${encodeURIComponent(station.id)}` +
      `&limit=24&transportations[]=bus&datetime=${encodeURIComponent(stamp)}`;
    const body = await getJson(url);
    return Array.isArray(body?.stationboard) ? body.stationboard : [];
  });
  const trips = new Map();
  for (const journey of boards.flat()) {
    if (!isPostAutoOperator(journey?.operator)) continue;
    const id = journey?.trip?.id;
    const date = journey?.trip?.date;
    if (!id || !date || trips.has(id)) continue;
    trips.set(id, { id, date });
    if (trips.size >= MAX_TRIPS) break;
  }
  return [...trips.values()];
}

async function loadVehicles(lat, lon, nowMs) {
  const stations = await stationsNear(lat, lon);
  const refs = await tripsNear(stations, nowMs);
  const trips = await mapPool(refs, 3, async (ref) => {
    const url =
      `${API}/trip?id=${encodeURIComponent(ref.id)}` +
      `&date=${encodeURIComponent(ref.date)}`;
    const body = await getJson(url);
    return Array.isArray(body?.trips) ? body.trips[0] : null;
  });
  const vehicles = [];
  for (const trip of trips) {
    const estimated = estimateTrip(trip, nowMs);
    if (estimated) vehicles.push(estimated);
  }
  return {
    fetchedAt: nowMs,
    positionSource: 'schedule',
    attribution:
      'Timetable and delays: transport.opendata.ch, data from opentransportdata.swiss. Positions are estimated, not GPS.',
    vehicles,
  };
}

export function postautoProxy() {
  function install(server) {
    server.middlewares.use('/api/postauto', async (req, res) => {
      const send = (status, body) => {
        res.writeHead(status, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(JSON.stringify(body));
      };
      if (!envEnabled()) {
        send(503, { error: 'PostAuto layer disabled' });
        return;
      }
      try {
        const url = new URL(req.url || '/', 'http://localhost');
        const lat = Number(url.searchParams.get('lat'));
        const lon = Number(url.searchParams.get('lon'));
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
          send(400, { error: 'lat and lon are required' });
          return;
        }
        if (!inSwitzerland(lat, lon)) {
          send(200, {
            fetchedAt: Date.now(),
            positionSource: 'schedule',
            vehicles: [],
            note: 'Outside Switzerland',
          });
          return;
        }
        const key = `${lat.toFixed(2)},${lon.toFixed(2)}`;
        const hit = cache.get(key);
        const nowMs = Date.now();
        if (hit && nowMs - hit.at < CACHE_MS) {
          send(200, hit.body);
          return;
        }
        const body = await loadVehicles(lat, lon, nowMs);
        cache.set(key, { at: nowMs, body });
        send(200, body);
      } catch (error) {
        send(502, { error: error?.message || 'PostAuto upstream failed' });
      }
    });
  }
  return {
    name: 'postauto-proxy',
    configureServer: install,
    configurePreviewServer: install,
  };
}
