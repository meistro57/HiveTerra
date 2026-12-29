'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const solver = require('../HiveTerra/solver.js');
const terrain = require('../HiveTerra/terrain.js');
const tiles = require('../HiveTerra/tiles.js');

const dataDir = path.resolve(__dirname, '../HiveTerra/data');
const manifest = require('../HiveTerra/data/coastal-tiles/manifest.json');
const southRaw = require('../HiveTerra/data/lake-michigan-illinois-beach.json');
const northRaw = require('../HiveTerra/data/coastal-tiles/lake-michigan-illinois-beach-north.json');
const clone = x => JSON.parse(JSON.stringify(x));

function sha256Text(text) {
  return crypto.createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');
}

function makeLocalFetch(delayMs = 0) {
  return async (url, opts) => {
    const rel = url.replace(/^data\//, '');
    const full = path.join(dataDir, rel);
    if (delayMs > 0) {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, delayMs);
        if (opts && opts.signal) {
          opts.signal.addEventListener('abort', () => {
            clearTimeout(timer);
            const e = new Error('aborted');
            e.name = 'AbortError';
            reject(e);
          }, { once: true });
        }
      });
    }
    if (!fs.existsSync(full)) return { ok: false, status: 404, text: async () => '' };
    const txt = fs.readFileSync(full, 'utf8');
    return { ok: true, status: 200, text: async () => txt, json: async () => JSON.parse(txt) };
  };
}

test('committed coastal-tiles manifest validates, preserves known-good south fixture and verifies real seam', () => {
  const checked = tiles.validateManifest(manifest);
  assert.equal(checked.tiles.length, 2);
  assert.equal(checked.tiles[0].id, 'il-beach-0-0');
  assert.equal(checked.tiles[0].subsetSha256, 'd9496095c942224550ba418aa02d05c44c31c5a46a34e326e020118eade43335');
  assert.equal(checked.tiles[1].id, 'il-beach-0-1');

  // Verify real N-S seam between Illinois Beach South and Illinois Beach North.
  const seam = tiles.checkTileSeam(southRaw, northRaw);
  assert.equal(seam.axis, 'north-south');
  assert.equal(seam.seamCoord, 4698400);
  assert.equal(seam.validPairs, 60);
  assert.equal(seam.reservoirPairs, 2);
  assert.equal(seam.reservoirMismatches, 0);
  assert.equal(seam.ok, true);
  assert(seam.rmsDiffMeters < 0.3);
});

test('manifest validation rejects mixed vertical datums, traversal paths and invalid simulation LOD', () => {
  const edits = [
    m => { m.verticalDatum = 'NAVD88'; },
    m => { m.provenance.sourceVerticalDatum = 'MSL'; },
    m => { m.simulationLod = 1; },
    m => { m.tiles[0].simulation.file = '../solver.js'; },
    m => { m.tiles[0].renderLods[1].file = '/etc/passwd.json'; },
    m => { m.tiles[0].bounds = [0, 0, 100, 100]; },
    m => { m.tiles[0].simulation.sha256 = 'not-a-hash'; }
  ];
  for (const edit of edits) {
    const m = clone(manifest);
    edit(m);
    assert.throws(() => tiles.validateManifest(m));
  }
});

test('seam check supports east-west alignment, skips no-data without fabricating and rejects datum mismatch', () => {
  const west = {
    horizontalCRS: 'EPSG:6345', verticalDatum: 'EPSG:5609', cellSize: 20,
    origin: [433400, 4698000], cols: 2, rows: 2,
    elevation: [178.0, 177.0, 178.0, null], cellType: [1, 1, 1, 0]
  };
  const east = {
    horizontalCRS: 'EPSG:6345', verticalDatum: 'EPSG:5609', cellSize: 20,
    origin: [433440, 4698000], cols: 2, rows: 2,
    elevation: [176.9, 175.0, 177.5, 175.0], cellType: [1, 2, 1, 2]
  };
  const ew = tiles.checkTileSeam(west, east);
  assert.equal(ew.axis, 'east-west');
  assert.equal(ew.validPairs, 1);
  assert.equal(ew.noDataPairs, 1);
  assert.equal(ew.ok, true);

  const badDatum = clone(east);
  badDatum.verticalDatum = 'NAVD88';
  assert.throws(() => tiles.checkTileSeam(west, badDatum), /datum/);

  const unaligned = clone(east);
  unaligned.origin = [433445, 4698000];
  assert.throws(() => tiles.checkTileSeam(west, unaligned), /aligned/);
});

test('bounded tile loader separates render LOD 1 from LOD 0 simulation, enforces LRU cache and cancellation', async () => {
  const verifySha = async (text, expected) => {
    if (sha256Text(text) !== expected) throw new Error('Tile SHA-256 checksum mismatch.');
  };

  // Tight cache cap (70,000 bytes) holds only 1 simulation tile (63 KB), forcing LRU eviction on the 2nd.
  const loader = tiles.createTileLoader(manifest, {
    baseUrl: 'data/',
    fetchFn: makeLocalFetch(0),
    verifySha256: verifySha,
    terrainParser: terrain,
    solver,
    maxCacheBytes: 70000,
    maxCachedTiles: 4
  });

  const south = await loader.loadSimulationTile('il-beach-0-0');
  assert.equal(south.role, 'simulation');
  assert.equal(south.lod, 0);
  assert.equal(south.grid.cols, 60);
  assert.equal(south.grid.missingCount, 5);

  // Cache hit on second load of same tile.
  await loader.loadSimulationTile('il-beach-0-0');
  assert.equal(loader.getStats().hits, 1);

  // Loading second 63 KB tile evicts the first to keep cachedBytes <= 70,000.
  const north = await loader.loadSimulationTile('il-beach-0-1');
  assert.equal(north.grid.missingCount, 32);
  assert.equal(north.grid.reservoirCount, 100);
  assert(loader.getStats().evictions >= 1);
  assert(loader.getStats().cachedBytes <= 70000);

  // Render LOD 1 is explicitly separated from simulation grids.
  const lod1 = await loader.loadRenderTile('il-beach-0-1', 1);
  assert.equal(lod1.lod, 1);
  assert.equal(lod1.cellSize, 40);
  assert.equal(lod1.cols, 30);
  assert.equal(lod1.rows, 25);
  assert.equal(lod1.role, 'render-only');
  assert.equal(lod1.simulationAllowed, false);

  // Cancellation aborts in-flight tile load cleanly without poisoning cache.
  const slowLoader = tiles.createTileLoader(manifest, {
    baseUrl: 'data/',
    fetchFn: makeLocalFetch(60),
    verifySha256: verifySha,
    terrainParser: terrain,
    solver
  });
  const pending = slowLoader.loadSimulationTile('il-beach-0-0');
  slowLoader.cancelAll();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(slowLoader.getStats().cancelled, 1);
  assert.equal(slowLoader.getStats().cachedTiles, 0);

  // Invalid-source checksum failure rejects cleanly.
  const badManifest = clone(manifest);
  badManifest.tiles[0].simulation.sha256 = '0'.repeat(64);
  const badLoader = tiles.createTileLoader(badManifest, {
    baseUrl: 'data/',
    fetchFn: makeLocalFetch(0),
    verifySha256: verifySha,
    terrainParser: terrain,
    solver
  });
  await assert.rejects(badLoader.loadSimulationTile('il-beach-0-0'), /checksum/i);
});

test('regional app boots through tiles.js loader and switches to verified Illinois Beach North tile', async () => {
  const root = path.resolve(__dirname, '../HiveTerra');
  const ids = new Map();
  const alerts = [];
  const context = {
    createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
    putImageData() {}, drawImage() {}, clearRect() {},
    strokeRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}
  };
  function element(id) {
    const el = {
      value: '', textContent: '', innerHTML: '', width: 720, height: 480,
      min: '-20', max: '20', parentElement: { clientWidth: 400 }, handlers: {},
      getContext: () => context,
      addEventListener(name, cb) { this.handlers[name] = cb; },
      dispatch(name, ev = {}) { this.handlers[name].call(this, ev); }
    };
    ids.set(id, el);
    return el;
  }
  const get = id => ids.get(id) || element(id);
  get('mode').value = 'lake';
  get('view').value = 'depth';
  get('riseRate').value = '0.5';
  get('playback').value = '60';

  const localFetch = makeLocalFetch(0);
  const sandbox = {
    document: { getElementById: get, createElement: () => ({ getContext: () => context }) },
    fetch: localFetch,
    AbortController,
    TextEncoder,
    performance: { now: () => 0 },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
    alert: msg => alerts.push(msg),
    FileReader: class {},
    addEventListener() {}
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  for (const name of ['solver.js', 'terrain.js', 'tiles.js', 'water-render.js', 'app.js']) {
    vm.runInContext(fs.readFileSync(path.join(root, name), 'utf8'), sandbox, { filename: name });
  }
  for (let i = 0; i < 40 && !/Illinois Beach/.test(get('projectReadout').textContent); i++) {
    await new Promise(r => setTimeout(r, 10));
  }
  assert.match(get('projectReadout').textContent, /Illinois Beach/);
  assert.match(get('tileCoverageReadout').textContent, /il-beach-0-0/);
  assert.match(get('tileCoverageReadout').textContent, /LOD 0/);

  get('terrainPreset').value = 'lake-north';
  get('terrainPreset').dispatch('change');
  for (let i = 0; i < 40 && !/Zion Shore/.test(get('projectReadout').textContent); i++) {
    await new Promise(r => setTimeout(r, 10));
  }
  assert.match(get('projectReadout').textContent, /Zion Shore/);
  assert.match(get('provenanceReadout').textContent, /32 no-data/);
  assert.match(get('tileCoverageReadout').textContent, /il-beach-0-1/);
  assert.match(get('tileCoverageReadout').textContent, /4698400/);
  assert.deepEqual(alerts, []);
});
