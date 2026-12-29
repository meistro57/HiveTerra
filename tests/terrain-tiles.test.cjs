'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../HiveTerra');
const regionRoot = path.join(root, 'data');
const tiles = require('../HiveTerra/terrain-tiles.js');
const manifest = JSON.parse(fs.readFileSync(path.join(regionRoot, 'lake-michigan-region.json'), 'utf8'));
const subtle = crypto.webcrypto.subtle;

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function bytesResponse(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const copy = Uint8Array.from(bytes);
  return { ok: true, arrayBuffer: async () => copy.buffer };
}

function fsFetch(base) {
  return async (url) => bytesResponse(fs.readFileSync(path.join(base, url)));
}

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

test('regional manifest validates and describes tiles, semantics, LODs and provenance', () => {
  tiles.validateManifest(manifest);
  assert.equal(manifest.format, 'hiveterra-region-v1');
  assert.equal(manifest.horizontalCRS, 'EPSG:6345');
  assert.equal(manifest.verticalDatum, 'EPSG:5609');
  assert.equal(manifest.baselineLevel, 176);
  assert.deepEqual(manifest.bounds, [433400, 4694400, 434600, 4698400]);
  assert.deepEqual(manifest.tileSize, { cols: 60, rows: 50 });
  assert.deepEqual(manifest.tileGrid, { cols: 1, rows: 4 });
  assert.equal(manifest.semantics.noFabricatedValues, true);
  assert.equal(tiles.getSimulationLod(manifest).id, 'sim-20m');
  assert.equal(tiles.getLod(manifest, 'render-40m').simulationUsable, false);
  assert.throws(() => tiles.requireSimulationLod(manifest, 'render-40m'), (error) => error.code === 'LOD_NOT_SIMULATION');
  assert.equal(manifest.tiles.length, 4);
  assert.equal(manifest.tiles[0].file, 'lake-michigan-illinois-beach.json');
  for (const entry of manifest.tiles) {
    const bytes = fs.readFileSync(path.join(regionRoot, entry.file));
    assert.equal(bytes.length, entry.bytes);
    assert.equal(sha256(bytes), entry.sha256);
    assert.deepEqual(entry.bounds, tiles.expectedTileBounds(manifest, entry.row, entry.col));
  }
});

test('manifest validation rejects mismatched datum, grid, paths, LOD roles and provenance', () => {
  const bads = [
    (m) => { m.horizontalCRS = 'EPSG:4326'; },
    (m) => { m.verticalDatum = 'EPSG:5703'; },
    (m) => { m.baselineLevel = 175; },
    (m) => { m.bounds[2] += 20; },
    (m) => { m.tileSize.cols = 59; },
    (m) => { m.semantics.noFabricatedValues = false; },
    (m) => { m.levelsOfDetail[1].simulationUsable = true; },
    (m) => { m.levelsOfDetail[1].role = 'simulation'; },
    (m) => { m.provenance.sourceCRS = 'EPSG:6345'; },
    (m) => { m.provenance.sourceTiles[0].url = 'http://example.test/x.tif'; },
    (m) => { m.tiles[1].file = '../outside.json'; },
    (m) => { m.tiles[1].file = 'https://example.test/tile.json'; },
    (m) => { m.tiles[1].sha256 = 'not-a-hash'; },
    (m) => { m.tiles[1].row = 0; m.tiles[1].col = 0; },
    (m) => { m.tiles[1].sourceTiles = ['unknown.tif']; },
    (m) => { m.tiles.pop(); },
  ];
  for (const mutate of bads) {
    const candidate = clone(manifest);
    mutate(candidate);
    assert.throws(() => tiles.validateManifest(candidate), (error) => error.code === 'INVALID_MANIFEST');
  }
});

test('loader verifies checksums, enforces bounded LRU cache and validates no-data/reservoir semantics', async () => {
  const loader = tiles.createLoader(manifest, { fetch: fsFetch(regionRoot), subtle, maxCacheBytes: 80000, maxCacheEntries: 2 });
  const records = await loader.loadRegion();
  assert.equal(records.length, 4);
  const stats = loader.getStats();
  assert.ok(stats.cacheEntries <= 2);
  assert.ok(stats.cacheBytes <= 80000);
  const byId = Object.fromEntries(records.map((record) => [record.entry.id, record.tile]));
  assert.equal(byId.r0c0.cellType.filter((v) => v === 0).length, 5);
  assert.equal(byId.r0c0.cellType.filter((v) => v === 2).length, 100);
  assert.equal(byId.r1c0.cellType.filter((v) => v === 0).length, 8);
  assert.equal(byId.r1c0.cellType.filter((v) => v === 2).length, 100);
  assert.equal(byId.r2c0.cellType.filter((v) => v === 2).length, 100);
  assert.equal(byId.r3c0.cellType.filter((v) => v === 2).length, 100);
  for (const tile of Object.values(byId)) {
    for (let i = 0; i < tile.cellType.length; i++) {
      if (tile.cellType[i] === 0) assert.equal(tile.elevation[i], null);
      else assert.ok(Number.isFinite(tile.elevation[i]));
      if (tile.cellType[i] === 2) assert.ok(tile.elevation[i] < manifest.baselineLevel);
    }
  }
  const again = await loader.loadTile('r1c0');
  assert.equal(again.id || again.origin[0], byId.r1c0.id || byId.r1c0.origin[0]);
  loader.clearCache();
  assert.equal(loader.getStats().cacheBytes, 0);
  loader.dispose();
  await assert.rejects(() => loader.loadTile('r1c0'), (error) => error.code === 'DISPOSED');
});

test('loader rejects bad checksums, byte lengths, JSON and invalid source cells', async () => {
  {
    const m = clone(manifest);
    m.tiles[1].sha256 = '0'.repeat(64);
    const loader = tiles.createLoader(m, { fetch: fsFetch(regionRoot), subtle });
    await assert.rejects(() => loader.loadTile('r1c0'), (error) => error.code === 'CHECKSUM_MISMATCH');
  }
  {
    const m = clone(manifest);
    m.tiles[1].bytes += 1;
    const loader = tiles.createLoader(m, { fetch: fsFetch(regionRoot), subtle });
    await assert.rejects(() => loader.loadTile('r1c0'), (error) => error.code === 'BYTE_LENGTH_MISMATCH');
  }
  {
    const m = clone(manifest);
    const raw = fs.readFileSync(path.join(regionRoot, m.tiles[1].file));
    const modified = Buffer.from('{not json');
    m.tiles[1].bytes = modified.length;
    m.tiles[1].sha256 = sha256(modified);
    const loader = tiles.createLoader(m, { fetch: async () => bytesResponse(modified), subtle });
    await assert.rejects(() => loader.loadTile('r1c0'), (error) => error.code === 'INVALID_SOURCE');
  }
  {
    const m = clone(manifest);
    const tile = JSON.parse(fs.readFileSync(path.join(regionRoot, m.tiles[1].file), 'utf8'));
    const noDataIndex = tile.cellType.indexOf(0);
    assert.ok(noDataIndex >= 0);
    tile.elevation[noDataIndex] = 170;
    const modified = Buffer.from(JSON.stringify(tile));
    m.tiles[1].bytes = modified.length;
    m.tiles[1].sha256 = sha256(modified);
    const loader = tiles.createLoader(m, { fetch: async () => bytesResponse(modified), subtle });
    await assert.rejects(() => loader.loadTile('r1c0'), (error) => error.code === 'NODATA_FABRICATION');
  }
  {
    const m = clone(manifest);
    const tile = JSON.parse(fs.readFileSync(path.join(regionRoot, m.tiles[1].file), 'utf8'));
    const reservoirIndex = tile.cellType.indexOf(2);
    tile.elevation[reservoirIndex] = manifest.baselineLevel + 1;
    const modified = Buffer.from(JSON.stringify(tile));
    m.tiles[1].bytes = modified.length;
    m.tiles[1].sha256 = sha256(modified);
    const loader = tiles.createLoader(m, { fetch: async () => bytesResponse(modified), subtle });
    await assert.rejects(() => loader.loadTile('r1c0'), (error) => error.code === 'INVALID_TILE');
  }
  {
    const loader = tiles.createLoader(manifest, { fetch: fsFetch(regionRoot), subtle });
    await assert.rejects(() => loader.loadTile('r1c0', { lod: 'render-40m' }), (error) => error.code === 'LOD_NOT_SIMULATION');
    await assert.rejects(() => loader.loadTile('missing'), (error) => error.code === 'UNKNOWN_TILE');
  }
});

test('loader cancellation rejects and aborts the underlying fetch', async () => {
  let aborted = false;
  const pendingFetch = (url, options) => new Promise((resolve, reject) => {
    if (options.signal) {
      options.signal.addEventListener('abort', () => {
        aborted = true;
        const error = new Error('aborted');
        error.name = 'AbortError';
        reject(error);
      });
    }
  });
  const loader = tiles.createLoader(manifest, { fetch: pendingFetch, subtle });
  const controller = new AbortController();
  const pending = loader.loadTile('r1c0', { signal: controller.signal });
  await new Promise((resolve) => setImmediate(resolve));
  controller.abort();
  await assert.rejects(() => pending, (error) => error.code === 'ABORTED');
  assert.equal(aborted, true);
});

test('seam and overlap checks catch edge discontinuities and overlap disagreements', async () => {
  const loader = tiles.createLoader(manifest, { fetch: fsFetch(regionRoot), subtle });
  const records = await loader.loadRegion();
  const seams = tiles.checkSeams(manifest, records);
  assert.equal(seams.seams.length, 3);
  assert.ok(seams.seams.every((seam) => seam.kind === 'vertical' && seam.cellsCompared > 0));
  assert.ok(seams.maxAbsStepM < 5);
  const bad = records.map((record) => ({ entry: record.entry, tile: clone(record.tile) }));
  bad[2].tile.elevation[0] += 50;
  assert.throws(() => tiles.checkSeams(manifest, bad), (error) => error.code === 'SEAM_MISMATCH');
  assert.throws(() => tiles.checkSeams(manifest, records.slice(0, 2)), (error) => error.code === 'COVERAGE_INCOMPLETE');

  const tileA = {
    cellSize: 20, origin: [0, 40], cols: 2, rows: 2,
    elevation: [180, 181, 182, 183], cellType: [1, 1, 1, 1]
  };
  const tileB = {
    cellSize: 20, origin: [20, 20], cols: 2, rows: 2,
    elevation: [183, 184, 185, 186], cellType: [1, 1, 1, 1]
  };
  const overlap = tiles.compareOverlap(tileA, tileB, { elevationToleranceM: 0 });
  assert.equal(overlap.overlapCells, 1);
  assert.equal(overlap.maxElevationDeltaM, 0);
  const shifted = clone(tileB);
  shifted.elevation[0] = 190;
  assert.throws(() => tiles.compareOverlap(tileA, shifted, { elevationToleranceM: 0.01 }), (error) => error.code === 'OVERLAP_MISMATCH');
  const wrongKind = clone(tileB);
  wrongKind.cellType[0] = 2;
  assert.throws(() => tiles.compareOverlap(tileA, wrongKind), (error) => error.code === 'OVERLAP_MISMATCH');
});
