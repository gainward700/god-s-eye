import { gunzipSync } from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const USER_AGENT = 'gods-eye-view-local';
const CACHE_MS = 60_000;
const SITE_CACHE_MS = 6 * 60 * 60_000;
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');

const counterCache = { at: 0, body: null };
const siteCache = { at: 0, sites: null };
const situationCache = { at: 0, body: null };
let tmcTables = null;

function envKey(name) {
  return process.env[name] || '';
}

function send(res, status, body) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(body));
}

async function soapPost(url, action, key, body) {
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'text/xml',
      SOAPAction: action,
      'User-Agent': USER_AGENT,
      'Accept-Encoding': 'gzip',
    },
    body,
  });
  const raw = Buffer.from(await response.arrayBuffer());
  const text =
    raw[0] === 0x1f && raw[1] === 0x8b
      ? gunzipSync(raw).toString('utf8')
      : raw.toString('utf8');
  if (!response.ok) throw new Error(`Traffic upstream HTTP ${response.status}`);
  return text;
}

export function tag(block, name) {
  const match = block.match(
    new RegExp(`<(?:[\\w.-]+:)?${name}(?:\\s[^>]*)?>([^<]*)<`),
  );
  return match ? match[1].trim() : '';
}

function coord(block, name) {
  const raw = tag(block, name);
  if (!raw) return NaN;
  return Number(raw);
}

function counterBody() {
  return `<?xml version="1.0" encoding="UTF-8"?>
<SOAP-ENV:Envelope xmlns:SOAP-ENV="http://schemas.xmlsoap.org/soap/envelope/">
  <SOAP-ENV:Body>
    <d2LogicalModel modelBaseVersion="2" xmlns="http://datex2.eu/schema/2/2_0">
      <exchange>
        <supplierIdentification>
          <country>ch</country>
          <nationalIdentifier>gods-eye-view-local</nationalIdentifier>
        </supplierIdentification>
      </exchange>
    </d2LogicalModel>
  </SOAP-ENV:Body>
</SOAP-ENV:Envelope>`;
}

function situationBody() {
  return `<?xml version="1.0" encoding="utf-8"?>
<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">
  <soap:Body>
    <d2LogicalModel modelBaseVersion="2" xmlns="http://datex2.eu/schema/2/2_0">
      <exchange>
        <supplierIdentification>
          <country>ch</country>
          <nationalIdentifier>FEDRO</nationalIdentifier>
        </supplierIdentification>
        <subscription>
          <operatingMode>operatingMode1</operatingMode>
          <subscriptionStartTime>2026-01-01T00:00:00.00+01:00</subscriptionStartTime>
          <subscriptionState>active</subscriptionState>
          <updateMethod>singleElementUpdate</updateMethod>
          <target><address></address><protocol>http</protocol></target>
        </subscription>
      </exchange>
    </d2LogicalModel>
  </soap:Body>
</soap:Envelope>`;
}

export function vehiclesInLastMinute(flowRatePerHour) {
  const rate = Number(flowRatePerHour);
  if (!Number.isFinite(rate) || rate < 0) return null;
  return rate / 60;
}

export function tmcCoord(raw) {
  const n = Number(String(raw || '').replace('+', ''));
  if (!Number.isFinite(n)) return null;
  return n / 100000;
}

export function parseSites(xml) {
  const sites = new Map();
  const blocks = xml.split(/<[^>]*measurementSiteRecord\b/).slice(1);
  for (const block of blocks) {
    const id = (block.match(/\bid="([^"]+)"/) || [])[1];
    const lat = coord(block, 'latitude');
    const lon = coord(block, 'longitude');
    if (!id || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const indexes = {};
    const chars = block.split(/measurementSpecificCharacteristics[^>]*index="/).slice(1);
    for (const part of chars) {
      const index = part.slice(0, part.indexOf('"'));
      indexes[index] = {
        kind: tag(part, 'specificMeasurementValueType'),
        vehicle: tag(part, 'vehicleType'),
      };
    }
    const offsetMatch = block.match(/offsetDistance[^>]*>\s*(\d+(?:\.\d+)?)\s*</);
    const offset = offsetMatch ? Number(offsetMatch[1]) : NaN;
    sites.set(id, {
      id,
      lat,
      lon,
      lane: tag(block, 'lane') || null,
      direction: tag(block, 'alertCDirectionCoded') || null,
      locationCode: tag(block, 'specificLocation') || null,
      tableVersion: tag(block, 'alertCLocationTableVersion') || null,
      offsetM: Number.isFinite(offset) ? offset : null,
      indexes,
    });
  }
  return sites;
}

export function parseMeasured(xml) {
  const measured = new Map();
  let measuredAt = null;
  const blocks = xml.split(/<[^>]*siteMeasurements\b/).slice(1);
  for (const block of blocks) {
    const id = (block.match(/measurementSiteReference[^>]*\bid="([^"]+)"/) || [])[1];
    const time = tag(block, 'measurementTimeDefault');
    if (time) measuredAt = time;
    if (!id) continue;
    const values = {};
    const parts = block.split(/measuredValue[^>]*index="/).slice(1);
    for (const part of parts) {
      const index = part.slice(0, part.indexOf('"'));
      const flow = tag(part, 'vehicleFlowRate');
      const speed = tag(part, 'speed');
      values[index] = {
        flow: flow === '' ? null : Number(flow),
        speed: speed === '' ? null : Number(speed),
      };
    }
    measured.set(id, { time, values });
  }
  return { measured, measuredAt };
}

function classify(site, reading) {
  let cars = 0;
  let lorries = 0;
  let other = 0;
  let carSpeed = null;
  let lorrySpeed = null;
  let sawFlow = false;
  for (const [index, meta] of Object.entries(site.indexes || {})) {
    const value = reading?.values?.[index];
    if (!value) continue;
    if (meta.kind === 'trafficFlow' && Number.isFinite(value.flow)) {
      const count = vehiclesInLastMinute(value.flow);
      sawFlow = true;
      if (meta.vehicle === 'car') cars += count;
      else if (meta.vehicle === 'lorry') lorries += count;
      else other += count;
    }
    if (meta.kind === 'trafficSpeed' && Number.isFinite(value.speed) && value.speed >= 0) {
      if (meta.vehicle === 'lorry') lorrySpeed = value.speed;
      else carSpeed = value.speed;
    }
  }
  return {
    carsPerMin: sawFlow ? cars : null,
    lorriesPerMin: sawFlow ? lorries : null,
    otherPerMin: sawFlow ? other : null,
    vehiclesPerMin: sawFlow ? cars + lorries + other : null,
    carSpeedKmh: carSpeed,
    lorrySpeedKmh: lorrySpeed,
  };
}

export function bearingDeg(lat1, lon1, lat2, lon2) {
  const north = lat2 - lat1;
  const east = (lon2 - lon1) * Math.cos((lat1 * Math.PI) / 180);
  if (north === 0 && east === 0) return null;
  return ((Math.atan2(east, north) * 180) / Math.PI + 360) % 360;
}

function headingFor(site, tables) {
  if (!site.locationCode || site.offsetM == null || site.offsetM < 40) return null;
  const table =
    tables[site.tableVersion] || tables['7.5'] || tables['7.4'] || tables['7.3'];
  const point = table?.get(site.locationCode);
  if (!point) return null;
  return bearingDeg(point.lat, point.lon, site.lat, site.lon);
}

async function loadCounters() {
  const key = envKey('OPENTRANSPORTDATA_COUNTERS_KEY');
  if (!key) throw new Error('Traffic counter key is not configured');
  const now = Date.now();
  const tables = await ensureTmc();
  if (!siteCache.sites || now - siteCache.at > SITE_CACHE_MS) {
    const xml = await soapPost(
      'https://api.opentransportdata.swiss/TDP/Soap_Datex2/Pull',
      'http://opentransportdata.swiss/TDP/Soap_Datex2/Pull/v1/pullMeasurementSiteTable',
      key,
      counterBody(),
    );
    siteCache.sites = parseSites(xml);
    siteCache.at = now;
  }
  const xml = await soapPost(
    'https://api.opentransportdata.swiss/TDP/Soap_Datex2/Pull',
    'http://opentransportdata.swiss/TDP/Soap_Datex2/Pull/v1/pullMeasuredData',
    key,
    counterBody(),
  );
  const { measured, measuredAt } = parseMeasured(xml);
  const sites = [];
  for (const site of siteCache.sites.values()) {
    const reading = measured.get(site.id);
    if (!reading) continue;
    sites.push({
      id: site.id,
      lat: site.lat,
      lon: site.lon,
      lane: site.lane,
      direction: site.direction,
      headingDeg: headingFor(site, tables),
      measuredAt: reading.time || measuredAt,
      ...classify(site, reading),
    });
  }
  return {
    fetchedAt: now,
    measuredAt,
    unit: 'vehicles in the last completed minute, one detector',
    attribution: 'Traffic counters: ASTRA / opentransportdata.swiss',
    sites,
  };
}

function parseDat(text) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter(Boolean);
  const header = lines[0].split(';');
  return lines.slice(1).map((line) => {
    const cols = line.split(';');
    const row = {};
    header.forEach((name, i) => {
      row[name] = cols[i] || '';
    });
    return row;
  });
}

function findNamed(dir, name) {
  const stack = [dir];
  while (stack.length) {
    const current = stack.pop();
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) stack.push(path);
      else if (entry.name === name) return path;
    }
  }
  return '';
}

async function ensureTmc() {
  if (tmcTables) return tmcTables;
  const tables = {};
  for (const version of ['7.3', '7.4', '7.5']) {
    const zip = join(ROOT, '.data/tmc', `tmc${version.replace('.', '')}.zip`);
    if (!existsSync(zip)) continue;
    const dir = join(ROOT, '.data/tmc', version);
    if (!existsSync(dir)) {
      execFileSync('python3', [
        '-c',
        'import sys, zipfile; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])',
        zip,
        dir,
      ]);
    }
    const pointsFile = findNamed(dir, 'POINTS.DAT');
    const segmentsFile = findNamed(dir, 'SEGMENTS.DAT');
    const points = new Map();
    const bySegment = new Map();
    if (pointsFile) {
      for (const row of parseDat(readFileSync(pointsFile, 'utf8'))) {
        const lat = tmcCoord(row.YCOORD);
        const lon = tmcCoord(row.XCOORD);
        if (!row.LCD || lat == null || lon == null) continue;
        points.set(row.LCD, { lat, lon });
        if (row.SEG_LCD && !bySegment.has(row.SEG_LCD))
          bySegment.set(row.SEG_LCD, { lat, lon });
      }
    }
    if (segmentsFile) {
      for (const row of parseDat(readFileSync(segmentsFile, 'utf8'))) {
        if (row.LCD && !points.has(row.LCD) && bySegment.has(row.LCD))
          points.set(row.LCD, bySegment.get(row.LCD));
      }
    }
    tables[version] = points;
  }
  tmcTables = tables;
  return tables;
}

function decodeXml(text) {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"');
}

export function parseSituations(xml, tables) {
  const out = [];
  const blocks = xml.split(/<[^>]*situationRecord\b/).slice(1);
  for (const block of blocks) {
    if (/<(?:[\w.-]+:)?cancel(?:\s[^>]*)?>\s*true\s*</.test(block)) continue;
    const status = tag(block, 'validityStatus');
    if (status && status !== 'active' && status !== 'definedByValidityTimeSpec')
      continue;
    const id = (block.match(/\bid="([^"]+)"/) || [])[1];
    const type = (block.match(/\bxsi:type="[^"]*:([^"]+)"/) || [])[1] || 'situation';
    const commentMatch = block.match(/lang="de-CH">([^<]*)</);
    const text = decodeXml(commentMatch ? commentMatch[1] : '')
      .replace(/\s+/g, ' ')
      .trim();
    let lat = coord(block, 'latitude');
    let lon = coord(block, 'longitude');
    const version = tag(block, 'alertCLocationTableVersion');
    const code = tag(block, 'specificLocation');
    if ((!Number.isFinite(lat) || !Number.isFinite(lon)) && code) {
      const table = tables[version] || tables['7.5'] || tables['7.4'] || tables['7.3'];
      const hit = table?.get(code);
      if (hit) {
        lat = hit.lat;
        lon = hit.lon;
      }
    }
    if (!id || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    out.push({
      id,
      type,
      lat,
      lon,
      text: text.slice(0, 280),
      locationCode: code || null,
      tableVersion: version || null,
    });
  }
  return out;
}

async function loadSituations() {
  const key = envKey('OPENTRANSPORTDATA_SITUATIONS_KEY');
  if (!key) throw new Error('Traffic situation key is not configured');
  const tables = await ensureTmc();
  const xml = await soapPost(
    'https://api.opentransportdata.swiss/TDP/Soap_Datex2/TrafficSituations/Pull',
    'http://opentransportdata.swiss/TDP/Soap_Datex2/Pull/v1/pullTrafficMessages',
    key,
    situationBody(),
  );
  return {
    fetchedAt: Date.now(),
    attribution: 'Traffic situations: ASTRA / opentransportdata.swiss',
    situations: parseSituations(xml, tables),
  };
}

function cachedProxy(path, enabledName, cache, loader) {
  function install(server) {
    server.middlewares.use(path, async (_req, res) => {
      if (process.env[enabledName] === '0') {
        send(res, 503, { error: 'Layer disabled' });
        return;
      }
      try {
        const now = Date.now();
        if (cache.body && now - cache.at < CACHE_MS) {
          send(res, 200, cache.body);
          return;
        }
        const body = await loader();
        cache.at = now;
        cache.body = body;
        send(res, 200, body);
      } catch (error) {
        send(res, 502, { error: error?.message || 'Traffic upstream failed' });
      }
    });
  }
  return install;
}

export function trafficCountersProxy() {
  const install = cachedProxy(
    '/api/traffic-counters',
    'TRAFFIC_COUNTERS_ENABLED',
    counterCache,
    loadCounters,
  );
  return {
    name: 'traffic-counters-proxy',
    configureServer: install,
    configurePreviewServer: install,
  };
}

export function trafficSituationsProxy() {
  const install = cachedProxy(
    '/api/traffic-situations',
    'TRAFFIC_SITUATIONS_ENABLED',
    situationCache,
    loadSituations,
  );
  return {
    name: 'traffic-situations-proxy',
    configureServer: install,
    configurePreviewServer: install,
  };
}
