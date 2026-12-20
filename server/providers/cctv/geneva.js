import {
  CCTV_SOURCE_FETCH_TIMEOUT_MS,
  DEFAULT_GENEVA_MAX_SOURCES,
  GENEVA_ANCHORS,
  GENEVA_CAMERAS_URL,
  GENEVA_GROUND_ELEVATION_M,
  GENEVA_IMAGE_ORIGIN,
  GENEVA_MAX_CATALOG_BYTES,
} from './constants.js';
import {
  cameraDisplayCode,
  fallbackHeadingFromId,
  pinnedCameraUrl,
  prioritizeSources,
} from './normalize.js';
import { discardBody, readResponseTextCapped } from '../common/http.js';

export const GENEVA_SOURCE_KIND = 'geneva-infomob';

const FRAME_NAME = /^CAM_[1-9]\d{0,3}\.jpg$/;
const DIRECTION_HEADING = Object.freeze({
  toLausanne: 40,
  toFrance: 230,
  toGeneva: 250,
});

export function isLikelyGenevaCoordinate(lat, lon) {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= 46.12 &&
    lat <= 46.32 &&
    lon >= 5.95 &&
    lon <= 6.33
  );
}

function pinnedFrameUrl(value) {
  const pinned = pinnedCameraUrl(value, GENEVA_IMAGE_ORIGIN);
  if (!pinned) return '';
  const url = new URL(pinned);
  const filename = url.pathname.split('/').pop() || '';
  return !url.search && !url.hash && FRAME_NAME.test(filename) ? url.href : '';
}

function headingFor(direction, cameraId) {
  const heading = DIRECTION_HEADING[String(direction || '').trim()];
  if (Number.isFinite(heading))
    return { headingDeg: heading, headingConfidence: 'low' };
  return {
    headingDeg: fallbackHeadingFromId(cameraId),
    headingConfidence: 'low',
  };
}

function cameraSource({
  objectId,
  name,
  direction,
  imageUrl,
  lat,
  lon,
  view,
}) {
  const url = pinnedFrameUrl(imageUrl);
  if (!url) return null;
  const cameraId = `ge-infomob-${objectId}-${view}`;
  const label = name || `Geneva camera ${objectId}`;
  const facing = direction ? ` (${direction})` : '';
  const pose = headingFor(direction, cameraId);
  return {
    id: cameraId,
    name: `${label}${facing}`,
    city: 'Geneva',
    cityId: 'geneva',
    provider: 'Canton of Geneva, Office cantonal des transports',
    lat,
    lon,
    headingDeg: pose.headingDeg,
    headingConfidence: pose.headingConfidence,
    pitchDeg: -18,
    fovDeg: 44,
    rangeM: 145,
    mountHeightM: 8,
    groundElevationM: GENEVA_GROUND_ELEVATION_M,
    feedType: 'image',
    url,
    snapshotUrl: url,
    sourceKind: GENEVA_SOURCE_KIND,
    license:
      'Données SITG, Canton of Geneva — open data, source credit required',
    code: cameraDisplayCode(label.toUpperCase()),
  };
}

/**
 * One INFOMOB_CAMERA feature -> one or two catalog sources. Frame URLs are
 * accepted only inside the official tercameras directory and only as
 * CAM_<n>.jpg, so a catalog edit cannot steer the proxy elsewhere.
 *
 * @param {{ attributes?: object, geometry?: { x?: number, y?: number } }} feature
 * @returns {object[]}
 */
export function genevaFeatureToSources(feature) {
  const attributes = feature?.attributes || {};
  const objectId = Number(attributes.OBJECTID);
  if (!Number.isInteger(objectId) || objectId < 1 || objectId > 9999) return [];
  const lat = Number(feature?.geometry?.y);
  const lon = Number(feature?.geometry?.x);
  if (!isLikelyGenevaCoordinate(lat, lon)) return [];
  const name = String(attributes.NOM || '')
    .replace(/\s+/g, ' ')
    .trim();
  const aller = cameraSource({
    objectId,
    name,
    direction: attributes.DIRECTION_ALLER,
    imageUrl: attributes.IMAGE_ALLER,
    lat,
    lon,
    view: 'aller',
  });
  const sources = aller ? [aller] : [];
  const retourUrl = String(attributes.IMAGE_RETOUR || '').trim();
  if (retourUrl && retourUrl !== String(attributes.IMAGE_ALLER || '').trim()) {
    const retour = cameraSource({
      objectId,
      name,
      direction: attributes.DIRECTION_RETOUR,
      imageUrl: retourUrl,
      lat,
      lon,
      view: 'retour',
    });
    if (retour) sources.push(retour);
  }
  return sources;
}

/**
 * Fetch the Geneva INFOMOB traffic cameras. The catalog is the keyless SITG
 * ArcGIS query; frames are JPEG stills on app2.ge.ch. The published dataset
 * says the stills are extracted at a regular interval, not as a continuous
 * video stream.
 *
 * @returns {Promise<Array<object>>}
 */
export async function loadGenevaSources() {
  try {
    const resp = await fetch(GENEVA_CAMERAS_URL, {
      headers: {
        Accept: 'application/json',
        'User-Agent': 'gods-eye-view-cctv-proxy/1.0',
      },
      redirect: 'manual',
      signal: AbortSignal.timeout(CCTV_SOURCE_FETCH_TIMEOUT_MS),
    });
    if (resp.status >= 300 && resp.status < 400) {
      console.warn(
        '[CCTV] Geneva catalog redirected; redirects are not followed',
      );
      await discardBody(resp);
      return [];
    }
    if (!resp.ok) {
      console.warn('[CCTV] Geneva camera download failed:', resp.status);
      await discardBody(resp);
      return [];
    }
    let text;
    try {
      text = await readResponseTextCapped(resp, GENEVA_MAX_CATALOG_BYTES);
    } catch (error) {
      if (error?.code === 'RESPONSE_TOO_LARGE') {
        console.warn('[CCTV] Geneva catalog body exceeded byte ceiling');
        return [];
      }
      throw error;
    }
    let payload;
    try {
      payload = JSON.parse(text);
    } catch {
      console.warn('[CCTV] Geneva catalog is not JSON');
      return [];
    }
    if (payload?.error) {
      console.warn('[CCTV] Geneva catalog returned an ArcGIS error');
      return [];
    }
    const cameras = (Array.isArray(payload?.features) ? payload.features : [])
      .flatMap(genevaFeatureToSources)
      .filter(Boolean);
    const unique = Array.from(
      new Map(cameras.map((camera) => [camera.id, camera])).values(),
    );
    const maxRaw = Number(
      process.env.CCTV_GENEVA_MAX_SOURCES || DEFAULT_GENEVA_MAX_SOURCES,
    );
    const maxCount = Number.isFinite(maxRaw)
      ? Math.max(1, Math.min(50, Math.floor(maxRaw)))
      : DEFAULT_GENEVA_MAX_SOURCES;
    const prioritized = prioritizeSources(unique, maxCount, GENEVA_ANCHORS);
    console.log(
      `[CCTV] Loaded Geneva camera sources: ${unique.length} (using nearest ${prioritized.length})`,
    );
    return prioritized;
  } catch (error) {
    console.warn('[CCTV] Geneva camera download error:', error?.message || error);
    return [];
  }
}
