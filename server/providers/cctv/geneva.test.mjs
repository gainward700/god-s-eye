import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCctvCatalog } from './catalog.js';
import {
  GENEVA_CAMERAS_URL,
  GENEVA_IMAGE_ORIGIN,
} from './constants.js';
import {
  genevaFeatureToSources,
  isLikelyGenevaCoordinate,
  loadGenevaSources,
} from './geneva.js';

function withEnv(t, env) {
  for (const [name, value] of Object.entries(env)) {
    const previous = process.env[name];
    t.after(() => {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    });
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}

const vengeron = {
  attributes: {
    OBJECTID: 1,
    NOM: 'Vengeron',
    DIRECTION_ALLER: 'toLausanne',
    DIRECTION_RETOUR: 'toFrance',
    IMAGE_ALLER: 'https://app2.ge.ch/tercameras/CAM_2.jpg',
    IMAGE_RETOUR: 'https://app2.ge.ch/tercameras/CAM_2.jpg',
  },
  geometry: { x: 6.1347, y: 46.2663 },
};

test('Geneva coordinates stay inside the published camera area', () => {
  assert.equal(isLikelyGenevaCoordinate(46.2663, 6.1347), true);
  assert.equal(isLikelyGenevaCoordinate(47.3769, 8.5417), false);
});

test('a Geneva feature keeps one pinned still when both directions share the image', () => {
  const sources = genevaFeatureToSources(vengeron);
  assert.equal(sources.length, 1);
  assert.equal(sources[0].id, 'ge-infomob-1-aller');
  assert.equal(sources[0].url, 'https://app2.ge.ch/tercameras/CAM_2.jpg');
  assert.equal(sources[0].feedType, 'image');
  assert.match(sources[0].license, /SITG/);
});

test('a Geneva feature drops frames outside the pinned image directory', () => {
  const sources = genevaFeatureToSources({
    ...vengeron,
    attributes: {
      ...vengeron.attributes,
      IMAGE_ALLER: 'https://evil.example/tercameras/CAM_2.jpg',
      IMAGE_RETOUR: 'https://app2.ge.ch/other/CAM_2.jpg',
    },
  });
  assert.deepEqual(sources, []);
  assert.equal(
    GENEVA_IMAGE_ORIGIN,
    'https://app2.ge.ch/tercameras/',
  );
});

test('the Geneva catalog fetch refuses redirects and loads the official query', async (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(String(url), GENEVA_CAMERAS_URL);
    assert.equal(init.redirect, 'manual');
    return Response.json({ features: [vengeron] });
  });
  const sources = await loadGenevaSources();
  assert.equal(sources.length, 1);
  assert.equal(sources[0].cityId, 'geneva');
});

test('CCTV catalog merges Geneva cameras and CCTV_GENEVA_ENABLED=0 skips the request', async (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  const sourceRoot = fs.mkdtempSync(
    path.join(os.tmpdir(), 'gev-cctv-catalog-geneva-'),
  );
  t.after(() => fs.rmSync(sourceRoot, { recursive: true, force: true }));
  withEnv(t, {
    CCTV_SOURCES_FILE: undefined,
    CCTV_SOURCES_JSON: undefined,
    CCTV_FORCE_AUSTIN: undefined,
    CCTV_PREFER_AUSTIN: undefined,
    CCTV_MAX_SOURCES: undefined,
    CCTV_GENEVA_ENABLED: undefined,
    CCTV_GENEVA_MAX_SOURCES: undefined,
  });
  const requested = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    requested.push(String(url));
    if (String(url) !== GENEVA_CAMERAS_URL) {
      return new Response('unavailable', { status: 503 });
    }
    return Response.json({ features: [vengeron] });
  });

  const sources = await createCctvCatalog({ sourceRoot })();
  assert.deepEqual(
    sources.map((source) => source.id),
    ['ge-infomob-1-aller'],
  );

  process.env.CCTV_GENEVA_ENABLED = '0';
  requested.length = 0;
  assert.deepEqual(await createCctvCatalog({ sourceRoot })(), []);
  assert.equal(
    requested.some((url) => url === GENEVA_CAMERAS_URL),
    false,
    'a disabled pack makes no request',
  );
});
