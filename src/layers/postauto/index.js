import { msg, t } from '../../i18n/index.js';
import { spriteDrawOrder } from '../../data/spriteOrder.js';
import { fromDegrees } from '../../geo/ellipsoid.js';
import { drawOf, findFrame } from '../../render/rendererOf.js';
import { cameraOf } from '../../render/rendererOf.js';
import { estimateAlongStops } from './estimate.js';

export const POSTAUTO_LAYER_ID = 'postauto';

const MAX_VIEW_HEIGHT_M = 80_000;
const REFRESH_MOVE_DEG = 0.04;

function markerImage(line) {
  const canvas = document.createElement('canvas');
  canvas.width = 72;
  canvas.height = 72;
  const ctx = canvas.getContext('2d');
  ctx.beginPath();
  ctx.arc(36, 36, 26, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(245, 197, 24, 0.28)';
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = '#f5c518';
  ctx.stroke();
  ctx.fillStyle = '#1b1b1b';
  ctx.font = 'bold 20px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(line || '?').slice(0, 4), 36, 37);
  return canvas.toDataURL();
}

/** Estimated PostAuto positions from timetable and delay, never GPS. */
export function createPostAutoLayer({ source } = {}) {
  if (typeof source?.getSnapshot !== 'function')
    throw new TypeError('PostAuto requires a snapshot source');

  let viewer = null;
  let enabled = false;
  let markers = null;
  let vehicles = [];
  let images = new Map();
  let lastUpdate = null;
  let lastError = null;
  let lastQuery = null;
  let timer = null;
  let request = null;
  let panel = null;

  const imageFor = (line) => {
    const key = String(line || '?');
    if (!images.has(key)) images.set(key, markerImage(key));
    return images.get(key);
  };

  const render = () => {
    if (viewer) findFrame(viewer)?.requestRender('postauto');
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
    const items = [];
    for (const vehicle of vehicles) {
      const place = estimateAlongStops(vehicle.stops, nowMs);
      if (!place) continue;
      items.push({
        id: `postauto:${vehicle.id}`,
        pos: fromDegrees(place.lon, place.lat),
        image: imageFor(vehicle.line),
        size: [28, 28],
        height: 'clampGround',
        disableDepthTest: Number.POSITIVE_INFINITY,
        show: true,
      });
    }
    markers.set(items);
    render();
  }

  async function refresh(force = false) {
    if (!enabled || !markers) return false;
    const here = pose();
    if (!here || !Number.isFinite(here.lat) || !Number.isFinite(here.lon))
      return false;
    if (here.height > MAX_VIEW_HEIGHT_M) {
      vehicles = [];
      lastError = msg('Zoom closer to estimate PostAuto positions');
      draw();
      panel?.invalidate();
      return false;
    }
    const moved =
      !lastQuery ||
      Math.abs(here.lat - lastQuery.lat) > REFRESH_MOVE_DEG ||
      Math.abs(here.lon - lastQuery.lon) > REFRESH_MOVE_DEG;
    if (!force && !moved && lastUpdate && Date.now() - lastUpdate < 30_000) {
      draw();
      return true;
    }
    request?.abort();
    const current = new AbortController();
    request = current;
    try {
      const snapshot = await source.getSnapshot({
        lat: here.lat,
        lon: here.lon,
        signal: current.signal,
      });
      if (current.signal.aborted || request !== current || !enabled) return false;
      vehicles = snapshot.vehicles;
      lastUpdate = snapshot.fetchedAt || Date.now();
      lastQuery = { lat: here.lat, lon: here.lon };
      lastError = null;
      draw();
      panel?.invalidate();
      return true;
    } catch (error) {
      if (current.signal.aborted || request !== current || !enabled) return false;
      lastError = error?.message || msg('PostAuto unavailable');
      panel?.invalidate();
      return false;
    } finally {
      if (request === current) request = null;
    }
  }

  function startTimer() {
    stopTimer();
    timer = setInterval(() => {
      if (!enabled) return;
      draw();
      refresh(false);
    }, 1000);
  }

  function stopTimer() {
    if (timer) clearInterval(timer);
    timer = null;
  }

  const layer = {
    id: POSTAUTO_LAYER_ID,
    name: 'PostAuto estimated',
    icon: '🚌',
    source: 'transport.opendata.ch',
    updateInterval: 30_000,

    init(nextViewer, { panel: nextPanel = null } = {}) {
      if (viewer) throw new Error('PostAuto layer is already initialized');
      viewer = nextViewer;
      panel = nextPanel;
      markers = drawOf(viewer).icons({
        id: 'postauto:markers',
        blend: 'translucent',
        drawOrder: spriteDrawOrder(POSTAUTO_LAYER_ID),
        show: false,
      });
    },

    enable() {
      enabled = true;
      if (markers) markers.show = true;
      startTimer();
      refresh(true);
    },

    disable() {
      enabled = false;
      request?.abort();
      request = null;
      stopTimer();
      vehicles = [];
      if (markers) {
        markers.clear();
        markers.show = false;
      }
      render();
    },

    async update() {
      return refresh(true);
    },

    destroy() {
      layer.disable();
      markers?.dispose();
      markers = null;
      viewer = null;
      panel = null;
    },

    getRowControls() {
      return {
        chips: [],
        info: t('Timetable position'),
        infoTitle: t(
          'Estimated from the timetable and delays via transport.opendata.ch. Not a GPS position. Data: opentransportdata.swiss.',
        ),
      };
    },

    getStats() {
      const nowMs = Date.now();
      const count = vehicles.filter((vehicle) =>
        estimateAlongStops(vehicle.stops, nowMs),
      ).length;
      return {
        count,
        lastUpdate,
        error: lastError,
      };
    },
  };

  return layer;
}
