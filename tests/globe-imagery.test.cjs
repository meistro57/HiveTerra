'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const Imagery = require('../HiveTerra/globe-imagery.js');
const GlobeCore = require('../HiveTerra/globe-core.js');
const GlobeRender = require('../HiveTerra/globe-render.js');

const REPO_ROOT = path.resolve(__dirname, '..');
const MANIFEST_PATH = path.join(REPO_ROOT, 'HiveTerra/data/earth-imagery/manifest.json');
const COMMITTED_MANIFEST = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));

test('validateManifest accepts committed NASA Blue Marble manifest and rejects tampered entries', () => {
  assert.equal(Imagery.validateManifest(COMMITTED_MANIFEST), COMMITTED_MANIFEST);

  const badPath = JSON.parse(JSON.stringify(COMMITTED_MANIFEST));
  badPath.levels[0].tiles[0].file = '../secret.jpg';
  assert.throws(() => Imagery.validateManifest(badPath), /Invalid Earth imagery tile/);

  const badVisualOnly = JSON.parse(JSON.stringify(COMMITTED_MANIFEST));
  badVisualOnly.visualOnly = false;
  assert.throws(() => Imagery.validateManifest(badVisualOnly), /visualOnly/);

  const badCrs = JSON.parse(JSON.stringify(COMMITTED_MANIFEST));
  badCrs.projection = 'EPSG:3857';
  assert.throws(() => Imagery.validateManifest(badCrs), /EPSG:4326/);

  const badSha = JSON.parse(JSON.stringify(COMMITTED_MANIFEST));
  badSha.base.sha256 = 'not-a-sha';
  assert.throws(() => Imagery.validateManifest(badSha), /offline baseline/);
});

test('visibleTiles handles antimeridian wrap, polar caps and regional LOD 2 zoom activation', () => {
  // 1. Antimeridian view (179 deg E): must include BOTH eastmost col 7 (135..180) and westmost col 0 (-180..-135)!
  const anti = Imagery.visibleTiles(COMMITTED_MANIFEST, { lat: 0, lon: 179, zoom: 2.0 });
  const antiCols = new Set(anti.lod1.map((t) => t.col));
  assert.ok(antiCols.has(7), 'antimeridian view must include col 7 (135..180 E)');
  assert.ok(antiCols.has(0), 'antimeridian view must include col 0 (-180..-135 W)');

  // 2. Polar view (86 deg N): must include all 8 northern-row (row 0) tiles around the pole.
  const pole = Imagery.visibleTiles(COMMITTED_MANIFEST, { lat: 86, lon: 0, zoom: 1.5 });
  const northCols = new Set(pole.lod1.filter((t) => t.row === 0).map((t) => t.col));
  assert.equal(northCols.size, 8, 'North Pole view must include all 8 longitude columns in row 0');

  // 3. Global orbital zoom (zoom 1.0): LOD 1 only (no premature LOD 2 fetch).
  const globalOrb = Imagery.visibleTiles(COMMITTED_MANIFEST, { lat: 42.43, lon: -87.80, zoom: 1.0 });
  assert.equal(globalOrb.activeLod, 1);
  assert.equal(globalOrb.lod2.length, 0);
  assert.ok(globalOrb.lod1.length > 0 && globalOrb.lod1.length <= 32);

  // 4. Zoomed into Lake Michigan / Illinois Beach (zoom 3.5): activates verified LOD 2 Great Lakes corridor!
  const lakesZoom = Imagery.visibleTiles(COMMITTED_MANIFEST, { lat: 42.43, lon: -87.80, zoom: 3.5 });
  assert.equal(lakesZoom.activeLod, 2);
  assert.ok(lakesZoom.lod2.length >= 1, 'Great Lakes zoom must activate LOD 2 tiles');
  assert.equal(lakesZoom.ordered[0].lod, 2, 'LOD 2 tiles are prioritized ahead of LOD 1');

  // 5. Zoomed into Tokyo (outside LOD 2 coverage): stays cleanly on LOD 1 with zero invented LOD 2 tiles.
  const tokyoZoom = Imagery.visibleTiles(COMMITTED_MANIFEST, { lat: 35.68, lon: 139.76, zoom: 3.5 });
  assert.equal(tokyoZoom.activeLod, 1);
  assert.equal(tokyoZoom.lod2.length, 0);
});

test('imagery streamer enforces bounded concurrency, LRU eviction, offline base and AbortController cancellation', async () => {
  let activeFetches = 0;
  let peakConcurrent = 0;
  const pendingResolvers = [];

  const mockFetch = (url, opts) => new Promise((resolve, reject) => {
    activeFetches++;
    peakConcurrent = Math.max(peakConcurrent, activeFetches);
    if (opts && opts.signal) {
      opts.signal.addEventListener('abort', () => {
        activeFetches = Math.max(0, activeFetches - 1);
        const err = new Error('Aborted');
        err.name = 'AbortError';
        reject(err);
      });
    }
    pendingResolvers.push(() => {
      activeFetches = Math.max(0, activeFetches - 1);
      resolve({
        ok: true,
        status: 200,
        arrayBuffer: async () => new ArrayBuffer(25000)
      });
    });
  });

  const streamer = Imagery.createImageryStreamer(COMMITTED_MANIFEST, {
    fetchFn: mockFetch,
    decodeTile: async (buf) => ({ width: 512, height: 512, bytes: buf.byteLength, closed: false, close() { this.closed = true; } }),
    createCanvas: null,
    maxConcurrent: 3,
    maxCachedTiles: 6,
    maxCacheBytes: 131072
  });

  // Load offline baseline first
  const basePromise = streamer.loadBase();
  assert.equal(pendingResolvers.length, 1);
  pendingResolvers.shift()();
  await basePromise;
  assert.equal(streamer.getStats().baseLoaded, true);

  // Orbit to North America -> starts bounded concurrent fetches (<= 3)
  streamer.updateView({ lat: 42.4, lon: -87.8, zoom: 3.2 });
  assert.ok(peakConcurrent <= 3, `peak concurrency ${peakConcurrent} exceeded cap 3`);
  assert.ok(streamer.getStats().inFlight > 0);

  // Rapidly orbit to opposite hemisphere (Indian Ocean) -> must abort non-visible North America fetches!
  const orbitRes = streamer.updateView({ lat: -25, lon: 95, zoom: 2.5 });
  assert.ok(orbitRes.aborted >= 1, 'rapid orbit across hemispheres must cancel non-visible in-flight fetches');
  assert.ok(streamer.getStats().abortedCount >= 1);

  // Drain all remaining fetches and verify LRU cache cap holds
  while (pendingResolvers.length > 0) {
    const fn = pendingResolvers.shift();
    fn();
    await new Promise((r) => setTimeout(r, 5));
  }
  const st = streamer.getStats();
  assert.ok(st.cachedTiles <= 6, `cached tiles ${st.cachedTiles} exceeded LRU maxCachedTiles 6`);
  assert.ok(st.cachedBytes <= 131072, `cached bytes ${st.cachedBytes} exceeded LRU maxCacheBytes`);
  streamer.dispose();
  assert.equal(streamer.getStats().inFlight, 0);
});

test('Canvas2D enhanced renderer supports natural imagery, day/night terminator contrast and clouds without blank frames', () => {
  const elevTex = new Uint8Array(GlobeCore.COLS * GlobeCore.ROWS * 4);
  for (let i = 0; i < elevTex.length; i += 4) {
    elevTex[i] = 28; elevTex[i + 1] = 88; elevTex[i + 2] = 132; elevTex[i + 3] = 255;
  }
  const imgW = 64, imgH = 32;
  const imgData = new Uint8ClampedArray(imgW * imgH * 4);
  for (let i = 0; i < imgData.length; i += 4) {
    imgData[i] = 74; imgData[i + 1] = 128; imgData[i + 2] = 68; imgData[i + 3] = 255;
  }

  const w = 120, h = 120;
  const view = GlobeCore.view(20, -40, 1.0);

  // Terminator mode: east side sunlit (sunLonOffset = +84 deg), west side night!
  const termPixels = new Uint8ClampedArray(w * h * 4);
  GlobeRender.cpuPixels(GlobeCore, elevTex, view, w, h, termPixels, 1, {
    enhanced: true,
    opts: { layer: 'natural', lighting: 'terminator', sunLonOffset: 38, sunLat: 12, clouds: true, cloudPhase: 0.4, atmosphere: true },
    imageryData: imgData,
    imageryW: imgW,
    imageryH: imgH
  });

  // Compare average luminance of left (west / night) vs right (east / sunlit) half of planet disk
  let leftSum = 0, leftN = 0, rightSum = 0, rightN = 0;
  for (let y = 35; y < 85; y++) {
    for (let x = 25; x < 55; x++) {
      const k = (y * w + x) * 4;
      leftSum += termPixels[k] + termPixels[k + 1] + termPixels[k + 2];
      leftN++;
    }
    for (let x = 65; x < 95; x++) {
      const k = (y * w + x) * 4;
      rightSum += termPixels[k] + termPixels[k + 1] + termPixels[k + 2];
      rightN++;
    }
  }
  const leftAvg = leftSum / leftN;
  const rightAvg = rightSum / rightN;
  assert.ok(rightAvg > leftAvg * 1.8, `sunlit hemisphere (${rightAvg.toFixed(1)}) must be substantially brighter than night hemisphere (${leftAvg.toFixed(1)})`);

  // Clouds off vs on changes pixels on the sunlit side
  const noCloudPixels = new Uint8ClampedArray(w * h * 4);
  GlobeRender.cpuPixels(GlobeCore, elevTex, view, w, h, noCloudPixels, 1, {
    enhanced: true,
    opts: { layer: 'natural', lighting: 'daylight', sunLonOffset: 38, sunLat: 18, clouds: false, cloudPhase: 0.4, atmosphere: true },
    imageryData: imgData,
    imageryW: imgW,
    imageryH: imgH
  });
  let diffs = 0;
  for (let i = 0; i < noCloudPixels.length; i += 4) {
    if (noCloudPixels[i] !== termPixels[i] || noCloudPixels[i + 1] !== termPixels[i + 1]) diffs++;
  }
  assert.ok(diffs > 500, 'toggling lighting/clouds must visibly alter rendered pixels');
});
