import { msg, t } from '../../i18n/index.js';
import { spriteDrawOrder } from '../../data/spriteOrder.js';
import { fromDegrees } from '../../geo/ellipsoid.js';
import { drawOf, findFrame, cameraOf } from '../../render/rendererOf.js';

const CAR_VIEW_HEIGHT_M = 7000;
const CAR_RANGE_DEG = 0.03;
const CAR_HALF_M = 140;

function carImage(kind) {
  const canvas = document.createElement('canvas');
  canvas.width = 48;
  canvas.height = 72;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = kind === 'lorry' ? '#f0b429' : '#ffffff';
  ctx.strokeStyle = '#12d6c5';
  ctx.lineWidth = 4;
  const top = kind === 'lorry' ? 8 : 14;
  const height = kind === 'lorry' ? 56 : 44;
  ctx.beginPath();
  ctx.roundRect(12, top, 24, height, 6);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#7ec8c0';
  ctx.fillRect(16, top + 8, 16, 10);
  return canvas.toDataURL();
}

function offsetMeters(lat, lon, headingDeg, meters) {
  const rad = (headingDeg * Math.PI) / 180;
  return {
    lat: lat + (meters * Math.cos(rad)) / 111320,
    lon: lon + (meters * Math.sin(rad)) / (111320 * Math.cos((lat * Math.PI) / 180)),
  };
}

function laneShiftM(lane) {
  const match = String(lane || '').match(/lane(\d+)/);
  const index = match ? Number(match[1]) : 1;
  return (index - 1) * 3.4;
}

function carsForSite(site, nowMs, kind) {
  const count = Math.round(kind === 'lorry' ? site.lorriesPerMin || 0 : site.carsPerMin || 0);
  const speed = kind === 'lorry' ? site.lorrySpeedKmh : site.carSpeedKmh;
  if (!count || !Number.isFinite(speed) || speed <= 0 || !Number.isFinite(site.headingDeg))
    return [];
  const speedMs = speed / 3.6;
  const nowSec = (nowMs / 1000) % 60;
  const cars = [];
  for (let i = 0; i < count; i += 1) {
    const passAt = ((i + 0.5) * 60) / count;
    let dt = nowSec - passAt;
    if (dt > 30) dt -= 60;
    if (dt < -30) dt += 60;
    const along = dt * speedMs;
    if (Math.abs(along) > CAR_HALF_M) continue;
    const onLane = offsetMeters(site.lat, site.lon, site.headingDeg + 90, laneShiftM(site.lane));
    const place = offsetMeters(onLane.lat, onLane.lon, site.headingDeg, along);
    cars.push({
      id: `${site.id}:${kind}:${i}`,
      lat: place.lat,
      lon: place.lon,
      headingDeg: site.headingDeg,
      kind,
    });
  }
  return cars;
}

function markerImage(label, fill, stroke) {
  const canvas = document.createElement('canvas');
  canvas.width = 72;
  canvas.height = 72;
  const ctx = canvas.getContext('2d');
  ctx.beginPath();
  ctx.arc(36, 36, 26, 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = stroke;
  ctx.stroke();
  ctx.fillStyle = '#102018';
  ctx.font = 'bold 18px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(label).slice(0, 4), 36, 37);
  return canvas.toDataURL();
}

function createTrafficLayer({
  id,
  name,
  sourceName,
  source,
  pickItems,
  labelOf,
  fill,
  stroke,
  info,
  infoTitle,
}) {
  if (typeof source?.getSnapshot !== 'function')
    throw new TypeError(`${id} requires a snapshot source`);

  let viewer = null;
  let enabled = false;
  let markers = null;
  let items = [];
  let images = new Map();
  let lastUpdate = null;
  let lastError = null;
  let timer = null;
  let panel = null;

  const imageFor = (label) => {
    const key = String(label);
    if (!images.has(key)) images.set(key, markerImage(key, fill, stroke));
    return images.get(key);
  };

  const render = () => {
    if (viewer) findFrame(viewer)?.requestRender(id);
  };

  function draw() {
    if (!markers) return;
    markers.set(
      items
        .filter((item) => Number.isFinite(item.lat) && Number.isFinite(item.lon))
        .map((item) => ({
          id: `${id}:${item.id}`,
          pos: fromDegrees(item.lon, item.lat),
          image: imageFor(labelOf(item)),
          size: [26, 26],
          height: 'clampGround',
          disableDepthTest: Number.POSITIVE_INFINITY,
          show: true,
        })),
    );
    render();
  }

  async function refresh() {
    if (!enabled) return false;
    try {
      const snapshot = await source.getSnapshot();
      items = pickItems(snapshot);
      lastUpdate = snapshot.fetchedAt || Date.now();
      lastError = null;
      draw();
      panel?.invalidate();
      return true;
    } catch (error) {
      lastError = error?.message || msg(`${name} unavailable`);
      panel?.invalidate();
      return false;
    }
  }

  const layer = {
    id,
    name,
    icon: '•',
    source: sourceName,
    updateInterval: 60_000,
    init(nextViewer, { panel: nextPanel = null } = {}) {
      if (viewer) throw new Error(`${name} is already initialized`);
      viewer = nextViewer;
      panel = nextPanel;
      markers = drawOf(viewer).icons({
        id: `${id}:markers`,
        blend: 'translucent',
        drawOrder: spriteDrawOrder(id),
        show: false,
      });
    },
    enable() {
      enabled = true;
      if (markers) markers.show = true;
      refresh();
      timer = setInterval(refresh, 60_000);
    },
    disable() {
      enabled = false;
      if (timer) clearInterval(timer);
      timer = null;
      items = [];
      if (markers) {
        markers.clear();
        markers.show = false;
      }
      render();
    },
    async update() {
      return refresh();
    },
    destroy() {
      layer.disable();
      markers?.dispose();
      markers = null;
      viewer = null;
      panel = null;
    },
    getRowControls() {
      return { chips: [], info: t(info), infoTitle: t(infoTitle) };
    },
    getStats() {
      return { count: items.length, lastUpdate, error: lastError };
    },
  };
  return layer;
}

export function createTrafficCountersLayer({ source } = {}) {
  if (typeof source?.getSnapshot !== 'function')
    throw new TypeError('Traffic counters requires a snapshot source');

  const id = 'traffic-counters';
  let viewer = null;
  let enabled = false;
  let markers = null;
  let cars = null;
  let sites = [];
  let images = new Map();
  let carImages = null;
  let lastUpdate = null;
  let lastError = null;
  let timer = null;
  let motion = null;
  let panel = null;

  const imageFor = (label) => {
    const key = String(label);
    if (!images.has(key))
      images.set(key, markerImage(key, 'rgba(46, 196, 182, 0.35)', '#2ec4b6'));
    return images.get(key);
  };

  const render = () => {
    if (viewer) findFrame(viewer)?.requestRender(id);
  };

  function pose() {
    if (!viewer) return null;
    try {
      return cameraOf(viewer).pose();
    } catch {
      return null;
    }
  }

  function draw(nowMs = Date.now()) {
    if (!markers) return;
    markers.set(
      sites
        .filter((site) => Number.isFinite(site.lat) && Number.isFinite(site.lon))
        .map((site) => ({
          id: `${id}:${site.id}`,
          pos: fromDegrees(site.lon, site.lat),
          image: imageFor(
            site.vehiclesPerMin == null ? '–' : String(Math.round(site.vehiclesPerMin)),
          ),
          size: [26, 26],
          height: 'clampGround',
          disableDepthTest: Number.POSITIVE_INFINITY,
          show: true,
        })),
    );
    if (cars) {
      const here = pose();
      const close =
        here &&
        Number.isFinite(here.height) &&
        here.height < CAR_VIEW_HEIGHT_M &&
        Number.isFinite(here.lat) &&
        Number.isFinite(here.lon);
      const drawn = [];
      if (close) {
        if (!carImages)
          carImages = { car: carImage('car'), lorry: carImage('lorry') };
        for (const site of sites) {
          if (
            Math.abs(site.lat - here.lat) > CAR_RANGE_DEG ||
            Math.abs(site.lon - here.lon) > CAR_RANGE_DEG
          )
            continue;
          for (const car of [
            ...carsForSite(site, nowMs, 'car'),
            ...carsForSite(site, nowMs, 'lorry'),
          ]) {
            drawn.push({
              id: `${id}:car:${car.id}`,
              pos: fromDegrees(car.lon, car.lat),
              image: carImages[car.kind],
              size: car.kind === 'lorry' ? [22, 34] : [18, 28],
              height: 'clampGround',
              rotationMode: 'course',
              course: car.headingDeg,
              disableDepthTest: Number.POSITIVE_INFINITY,
              show: true,
            });
          }
        }
      }
      cars.set(drawn);
    }
    render();
  }

  async function refresh() {
    if (!enabled) return false;
    try {
      const snapshot = await source.getSnapshot();
      sites = snapshot.sites || [];
      lastUpdate = snapshot.fetchedAt || Date.now();
      lastError = null;
      draw();
      panel?.invalidate();
      return true;
    } catch (error) {
      lastError = error?.message || msg('Traffic counters unavailable');
      panel?.invalidate();
      return false;
    }
  }

  const layer = {
    id,
    name: 'Traffic counters',
    icon: '•',
    source: 'ASTRA counters',
    updateInterval: 60_000,
    init(nextViewer, { panel: nextPanel = null } = {}) {
      if (viewer) throw new Error('Traffic counters is already initialized');
      viewer = nextViewer;
      panel = nextPanel;
      markers = drawOf(viewer).icons({
        id: `${id}:markers`,
        blend: 'translucent',
        drawOrder: spriteDrawOrder(id),
        show: false,
      });
      cars = drawOf(viewer).icons({
        id: `${id}:cars`,
        blend: 'translucent',
        drawOrder: spriteDrawOrder(id),
        show: false,
      });
    },
    enable() {
      enabled = true;
      if (markers) markers.show = true;
      if (cars) cars.show = true;
      refresh();
      timer = setInterval(refresh, 60_000);
      motion = setInterval(() => {
        if (enabled) draw();
      }, 120);
    },
    disable() {
      enabled = false;
      if (timer) clearInterval(timer);
      if (motion) clearInterval(motion);
      timer = null;
      motion = null;
      sites = [];
      if (markers) {
        markers.clear();
        markers.show = false;
      }
      if (cars) {
        cars.clear();
        cars.show = false;
      }
      render();
    },
    async update() {
      return refresh();
    },
    destroy() {
      layer.disable();
      markers?.dispose();
      cars?.dispose();
      markers = null;
      cars = null;
      viewer = null;
      panel = null;
    },
    getRowControls() {
      return {
        chips: [],
        info: t(msg('Last minute, one detector')),
        infoTitle: t(
          msg(
            'Each marker is one detector on one lane, not a region. The number is vehicles that passed in the last completed minute. Close up, cars are drawn from that count and the measured average speed. They are not tracked vehicles. Source: ASTRA / opentransportdata.swiss.',
          ),
        ),
      };
    },
    getStats() {
      return { count: sites.length, lastUpdate, error: lastError };
    },
  };
  return layer;
}

export function createTrafficSituationsLayer({ source } = {}) {
  return createTrafficLayer({
    id: 'traffic-situations',
    name: 'Traffic situations',
    sourceName: 'ASTRA situations',
    source,
    pickItems: (snapshot) => snapshot.situations || [],
    labelOf: () => '!',
    fill: 'rgba(230, 90, 60, 0.35)',
    stroke: '#e65a3c',
    info: msg('Road messages'),
    infoTitle: msg(
      'Active traffic messages from ASTRA: jams, works, closures. Placed from coordinates or the TMC location table. Source: opentransportdata.swiss.',
    ),
  });
}
