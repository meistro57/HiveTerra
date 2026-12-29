'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const core = require('../HiveTerra/globe-core.js');
const geo = require('../HiveTerra/globe-geo.js');
const manifest = require('../HiveTerra/data/globe/manifest.json');
const globeDir = path.resolve(__dirname, '../HiveTerra/data/globe');
const chunkBuffers = manifest.chunks.map(c => fs.readFileSync(path.join(globeDir, c.file)));

test('verified UTM16N <-> WGS84/GRS80 coordinate fixtures match Illinois Beach corners and global points to <1 mm', () => {
  // Exact Illinois Beach measured survey bounds [433400, 4697400, 434600, 4698400], center (434000, 4697900).
  const center = geo.utmToLatLon(434000, 4697900, 16, true);
  assert(Math.abs(center.lat - 42.4306103) < 1e-6, `unexpected center lat ${center.lat}`);
  assert(Math.abs(center.lon - (-87.8023617)) < 1e-6, `unexpected center lon ${center.lon}`);

  const corners = [
    ['SW', 433400, 4697400, 42.4260565, -87.8095972],
    ['SE', 434600, 4697400, 42.4261586, -87.7950113],
    ['NE', 434600, 4698400, 42.4351637, -87.7951251],
    ['NW', 433400, 4698400, 42.4350616, -87.8097131]
  ];
  for (const [label, E, N, expLat, expLon] of corners) {
    const ll = geo.utmToLatLon(E, N, 16, true);
    assert(Math.abs(ll.lat - expLat) < 1e-6, `${label} lat mismatch`);
    assert(Math.abs(ll.lon - expLon) < 1e-6, `${label} lon mismatch`);
    const back = geo.latLonToUTM(ll.lat, ll.lon, 16);
    assert(Math.abs(back.easting - E) < 1e-3, `${label} easting round-trip error > 1 mm`);
    assert(Math.abs(back.northing - N) < 1e-3, `${label} northing round-trip error > 1 mm`);
  }

  // Known global fixtures: Equator central meridian, Greenwich, Southern Hemisphere, Antimeridian.
  const eq = geo.latLonToUTM(0, 3, 31);
  assert(Math.abs(eq.easting - 500000) < 1e-4);
  assert(Math.abs(eq.northing - 0) < 1e-4);

  const globalPoints = [
    [51.4779, 0.0],
    [-33.8688, 151.2093],
    [10.0, 179.5],
    [10.0, -179.5],
    [-54.8019, -68.3030]
  ];
  for (const [lat, lon] of globalPoints) {
    const u = geo.latLonToUTM(lat, lon);
    const back = geo.utmToLatLon(u.easting, u.northing, u.zone, u.hemisphere === 'N');
    assert(Math.abs(back.lat - lat) < 1e-7, `lat round-trip failed for (${lat},${lon})`);
    assert(Math.abs(geo.wrapLon(back.lon - lon)) < 1e-7, `lon round-trip failed for (${lat},${lon})`);
  }
});

test('local floating-origin ENU offsets preserve metric span and separate vertical datums', () => {
  const reg = geo.getRegion('lake');
  assert.ok(reg);
  assert.match(reg.horizontalCRS, /EPSG:6345/);
  assert.match(reg.verticalDatum, /EPSG:5609/);
  assert.match(reg.globalDatumNote, /separate/i);

  const sw = reg.footprintLatLon[0];
  const se = reg.footprintLatLon[1];
  const nw = reg.footprintLatLon[3];
  const swEnu = geo.localOriginOffset(sw.lat, sw.lon, reg.lat, reg.lon);
  const seEnu = geo.localOriginOffset(se.lat, se.lon, reg.lat, reg.lon);
  const nwEnu = geo.localOriginOffset(nw.lat, nw.lon, reg.lat, reg.lon);
  const southEdgeM = Math.hypot(seEnu.east - swEnu.east, seEnu.north - swEnu.north);
  const westEdgeM = Math.hypot(nwEnu.east - swEnu.east, nwEnu.north - swEnu.north);
  // Exact 1,200 m x 1,000 m UTM16N footprint (scale factor k~0.99966 => ~1200.4 m x 1000.3 m geodesic).
  assert(Math.abs(southEdgeM - 1200.4) < 0.5, `expected ~1200.4 m south edge, got ${southEdgeM}`);
  assert(Math.abs(westEdgeM - 1000.3) < 0.5, `expected ~1000.3 m west edge, got ${westEdgeM}`);
  assert(Math.abs(swEnu.up) < 0.2 && Math.abs(seEnu.up) < 0.2);
});

test('region registry detects verified Illinois Beach coverage and reports explicit no-coverage elsewhere', () => {
  const reg = geo.getRegion('lake');
  assert.equal(geo.findRegionAt(reg.lat, reg.lon, 0).id, 'lake');
  assert.equal(geo.findRegionAt(0, -140, 0.02), null);
  assert.equal(geo.findRegionAt(35.68, 139.65, 0.02), null);
  const nearPacific = geo.nearestRegion(0, -140);
  assert.equal(nearPacific.region.id, 'lake');
  assert(nearPacific.distanceKm > 6000 && nearPacific.distanceKm < 8000);
  const lodFar = geo.lodInfoForZoom(5.0, nearPacific.distanceKm);
  assert.equal(lodFar.localAvailable, false);
  assert.match(lodFar.label, /no local survey/i);
  const lodNear = geo.lodInfoForZoom(5.0, 0);
  assert.equal(lodNear.localAvailable, true);
});

test('progressive visible-LOD chunk streamer fetches only visible bands and bounds cache via LRU eviction', async () => {
  // Zoomed on Illinois Beach (42.43 N, zoom 4.5): Southern Hemisphere chunk 0 is not visible.
  const northVisible = geo.visibleChunkIndices(manifest, { lat: 42.43, lon: -87.8, zoom: 4.5 }, 800, 600);
  assert(northVisible.includes(2) || northVisible.includes(3));
  assert(!northVisible.includes(0), 'chunk 0 (-90..-45 deg) must not be requested when zoomed on Lake Michigan');

  // Bounded cache of 2 chunks (259,200 bytes) with maxConcurrent = 1.
  let maxObservedInFlight = 0;
  let inFlightNow = 0;
  const fetched = [];
  const streamer = geo.createChunkStreamer(manifest, {
    maxConcurrent: 1,
    maxCacheBytes: 259200,
    fetchChunk: async (_meta, idx) => {
      inFlightNow++;
      maxObservedInFlight = Math.max(maxObservedInFlight, inFlightNow);
      fetched.push(idx);
      await new Promise(r => setTimeout(r, 5));
      inFlightNow--;
      return chunkBuffers[idx];
    }
  });

  streamer.requestVisible({ lat: 42.43, lon: -87.8, zoom: 4.5 }, 800, 600);
  for (let i = 0; i < 40 && streamer.getStats().inFlightChunks > 0; i++) {
    await new Promise(r => setTimeout(r, 10));
  }
  assert.equal(maxObservedInFlight, 1, 'concurrency cap respected');
  const stNorth = streamer.getStats();
  assert(stNorth.cachedBytes <= 259200, 'cache stays within bound');
  assert(!fetched.includes(0), 'unseen southern band was not downloaded');

  // Progressive texture marks unloaded rows cleanly without crashing.
  const tex = geo.buildProgressiveTexture(core, streamer.values, streamer.isRowLoaded);
  assert.equal(tex.length, core.ROWS * core.COLS * 4);
  assert.equal(tex[3], 255);

  // Now pan to Antarctica (lat -78, zoom 4.5): streams chunk 0 and evicts oldest chunk to stay <= 259,200 bytes.
  streamer.requestVisible({ lat: -78, lon: 0, zoom: 4.5 }, 800, 600);
  for (let i = 0; i < 40 && (streamer.getStats().inFlightChunks > 0 || !streamer.isLoaded(0)); i++) {
    await new Promise(r => setTimeout(r, 10));
  }
  const stSouth = streamer.getStats();
  assert.equal(streamer.isLoaded(0), true);
  assert(stSouth.cachedBytes <= 259200, `LRU eviction kept cache bounded (${stSouth.cachedBytes})`);
});

test('deterministic globe <-> Illinois Beach handoff serialization and shortest-arc antimeridian interpolation', () => {
  const toSurvey = geo.buildSurveyHandoffUrl('lake', { lat: 42.43, lon: -87.80, zoom: 3.5 });
  assert.match(toSurvey, /^landscape\/\?from=globe&region=lake/);
  const parsedArrival = geo.parseHandoffParams(toSurvey.split('?')[1]);
  assert.equal(parsedArrival.from, 'globe');
  assert.equal(parsedArrival.region, 'lake');
  assert.equal(parsedArrival.entry, 'orbit-flyin');
  assert(Math.abs(parsedArrival.lat - 42.43061) < 1e-4);

  const backToGlobe = geo.buildGlobeReturnUrl('lake', { lat: parsedArrival.returnLat, lon: parsedArrival.returnLon, zoom: parsedArrival.returnZoom });
  assert.match(backToGlobe, /^\.\.\/globe\.html\?return=lake&from=landscape/);
  const parsedReturn = geo.parseHandoffParams(backToGlobe.split('?')[1]);
  assert.equal(parsedReturn.isReturn, true);
  assert.equal(parsedReturn.from, 'landscape');
  assert.equal(parsedReturn.region, 'lake');
  assert.equal(parsedReturn.zoom, 3.5);

  // Shortest-arc interpolation across the antimeridian (+175 -> -175 crosses 180, not 0).
  const mid = geo.interpolateGlobeView({ lat: 0, lon: 175, zoom: 1 }, { lat: 0, lon: -175, zoom: 3 }, 0.5);
  assert(Math.abs(Math.abs(mid.lon) - 180) < 1e-6, `expected antimeridian crossing, got lon=${mid.lon}`);
  assert.equal(mid.zoom, 2);
});

test('globe controller with globe-geo.js streams progressively, switches to low-power Canvas2D and builds handoff', async () => {
  const root = path.resolve(__dirname, '../HiveTerra');
  const els = new Map();
  let draws = 0;
  const errors = [];
  const ctx = {
    createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
    putImageData() { draws++; },
    setTransform() {}, clearRect() {}, save() {}, restore() {},
    beginPath() {}, closePath() {}, arc() {}, fill() {}, stroke() {},
    moveTo() {}, lineTo() {}, measureText(t) { return { width: t.length * 7 }; },
    strokeText() {}, fillText() {}
  };
  function get(id) {
    if (!els.has(id)) {
      els.set(id, {
        id, hidden: false, textContent: '', value: 'auto', width: 320, height: 240,
        dataset: {}, handlers: {},
        getContext(type) { return type === '2d' ? ctx : null; },
        addEventListener(name, cb) { this.handlers[name] = cb; },
        getBoundingClientRect() { return { left: 0, top: 0, width: 640, height: 420 }; },
        setPointerCapture() {},
        dispatch(name, event = {}) { if (this.handlers[name]) this.handlers[name](event); }
      });
    }
    return els.get(id);
  }
  const sandbox = {
    document: {
      getElementById: get,
      body: { dataset: {} },
      createElement: () => ({ getContext: type => (type === '2d' ? ctx : null) })
    },
    location: { search: '', href: '' },
    devicePixelRatio: 1,
    Map,
    performance: { now: () => Date.now() },
    matchMedia: () => ({ matches: false }),
    requestAnimationFrame: cb => setTimeout(() => cb(Date.now()), 0),
    addEventListener() {},
    fetch: async url => ({
      ok: true,
      json: async () => manifest,
      arrayBuffer: async () => {
        const bytes = fs.readFileSync(path.join(root, url));
        return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      }
    }),
    console: { error: e => errors.push(e) }
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  for (const name of ['globe-core.js', 'globe-geo.js', 'globe-render.js', 'globe.js']) {
    vm.runInContext(fs.readFileSync(path.join(root, name), 'utf8'), sandbox, { filename: name });
  }
  for (let i = 0; i < 100 && (!draws || !sandbox.__HIVETERRA_GLOBE__); i++) {
    await new Promise(r => setTimeout(r, 10));
  }
  assert(draws > 0);
  const api = sandbox.__HIVETERRA_GLOBE__;
  assert.ok(api);
  api.selectRegion('lake');
  await new Promise(r => setTimeout(r, 50));
  assert.equal(get('coverageBadge').dataset.state, 'available');
  assert.match(get('utmReadout').textContent, /EPSG:6345/);
  assert.match(get('streamReadout').textContent, /Bands/);

  const handoffUrl = api.startHandoff('lake', true);
  assert.match(handoffUrl, /^landscape\/\?from=globe&region=lake/);

  api.selectLatLon(0, -140);
  await new Promise(r => setTimeout(r, 30));
  assert.equal(get('coverageBadge').dataset.state, 'none');
  assert.match(get('regionStatus').textContent, /No local simulation/);
  assert.deepEqual(errors, []);
});
