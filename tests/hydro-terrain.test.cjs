'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const HT = require('../HiveTerra/hydro-terrain.js');
const H = require('../HiveTerra/hydro-core.js');
const Solver = require('../HiveTerra/solver.js');

const ROOT = path.resolve(__dirname, '..');
const MANIFEST_PATH = path.join(ROOT, 'HiveTerra/data/coastal-tiles/manifest.json');
const SOUTH_PATH = path.join(ROOT, 'HiveTerra/data/lake-michigan-illinois-beach.json');
const NORTH_PATH = path.join(ROOT, 'HiveTerra/data/coastal-tiles/lake-michigan-illinois-beach-north.json');
const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
const southText = fs.readFileSync(SOUTH_PATH, 'utf8');
const southRaw = JSON.parse(southText);
const adapted = HT.adaptTerrainTile(southText, manifest, 'il-beach-0-0');

function cloneManifest() { return JSON.parse(JSON.stringify(manifest)); }
function tamperedAdapt(mutate) {
  const raw = JSON.parse(southText);
  mutate(raw);
  const text = JSON.stringify(raw);
  const m = cloneManifest();
  const tile = m.tiles.find(t => t.id === 'il-beach-0-0');
  const bytes = HT.sha256Hex ? new TextEncoder().encode(text).length : Buffer.byteLength(text);
  tile.simulation.bytes = bytes;
  tile.simulation.sha256 = HT.sha256Hex(text);
  return { text, manifest: m };
}
function advance(sim, target) { return H.advanceTo(sim, target, 200000); }

test('adapter verifies exact Illinois Beach file/subset checksums, datum, alignment, masks and orientation', () => {
  assert.equal(HT.sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.deepEqual(adapted.counts, { totalCells: 3000, activeCells: 2895, reservoirCells: 100, noDataCells: 5, validCells: 2995 });
  assert.equal(adapted.cellSize, 20);
  assert.deepEqual(adapted.origin, [433400, 4698400]);
  assert.deepEqual(adapted.bounds, [433400, 4697400, 434600, 4698400]);
  assert.equal(adapted.checksums.fileSha256, '2eedd0e9f6d02f47baaa6c3700a4ec28d38c1ce63df34563d399cc4d0125f7d8');
  assert.equal(adapted.checksums.subsetSha256, 'd9496095c942224550ba418aa02d05c44c31c5a46a34e326e020118eade43335');
  assert.equal(adapted.checksums.fileBytes, 63044);
  assert.equal(adapted.checksums.verified, true);
  assert.equal(adapted.checksums.fileSha256, adapted.checksums.manifestFileSha256);
  assert.equal(adapted.checksums.subsetSha256, adapted.checksums.manifestSubsetSha256);
  assert.equal(adapted.verticalDatum, 'EPSG:5609');
  assert.equal(adapted.horizontalCRS, 'EPSG:6345');
  assert.equal(adapted.vertical.mapping, 'z_local = z_IGLD85 - 176.0 m; z_IGLD85 = z_local + 176.0 m');
  for (const level of [170.3, 176, 176.3, 181.5]) {
    assert.ok(Math.abs(adapted.vertical.localToIgld85(adapted.vertical.igld85ToLocal(level)) - level) < 1e-12);
  }
  // No-data cells keep null bed semantics, not zero, and are oriented north-to-south -> south-to-north.
  for (const surveyRow of [13, 14, 15, 16, 20]) {
    const coreJ = adapted.rows - 1 - surveyRow;
    const idx = coreJ * adapted.cols + 25;
    assert.equal(adapted.noDataMask[idx], 1);
    assert.equal(adapted.activeMask[idx], 0);
    assert.equal(adapted.reservoirMask[idx], 0);
    assert.equal(adapted.bedLocalIgld85[idx], null);
    assert.equal(adapted.bedLocal[idx], 0);
  }
  assert.equal(adapted.activeMask[0], 1);
  assert.equal(adapted.reservoirMask[adapted.rows * adapted.cols - 1], 1);
  assert.equal(adapted.reservoirMask[(adapted.rows - 1) * adapted.cols + 59], 1);
  assert.equal(adapted.activeMask[(adapted.rows - 1) * adapted.cols + 59], 0);
  // Raw input object was not mutated.
  assert.deepEqual(JSON.parse(southText), southRaw);
  // North tile also verifies from the same manifest.
  const northText = fs.readFileSync(NORTH_PATH, 'utf8');
  const north = HT.adaptTerrainTile(northText, manifest, 'il-beach-0-1');
  assert.deepEqual(north.counts, { totalCells: 3000, activeCells: 2868, reservoirCells: 100, noDataCells: 32, validCells: 2968 });
  assert.equal(north.checksums.subsetSha256, '4048d543f061866bd6c63366c6f06f44d56f832094aaf7606ba0102f123e1888');
  assert.match(adapted.provenance.product, /2012 USACE NCMP/);
  assert.ok(adapted.limitations.some(l => /2012/.test(l) && /Historical/.test(l)));
});

test('adapter rejects unavailable tiles, checksum/alignment tampering, incompatible datums and invalid no-data/semantics', () => {
  assert.throws(() => HT.adaptTerrainTile(southText, manifest, 'il-beach-missing'), /not available/i);
  const wrongDatumManifest = cloneManifest();
  wrongDatumManifest.verticalDatum = 'EPSG:5703';
  assert.throws(() => HT.adaptTerrainTile(southText, wrongDatumManifest, 'il-beach-0-0'), /vertical datum/i);
  const wrongCrs = cloneManifest();
  wrongCrs.horizontalCRS = 'EPSG:4326';
  assert.throws(() => HT.adaptTerrainTile(southText, wrongCrs, 'il-beach-0-0'), /horizontal CRS/i);
  const wrongBaseline = cloneManifest();
  wrongBaseline.baselineLevel = 175;
  assert.throws(() => HT.adaptTerrainTile(southText, wrongBaseline, 'il-beach-0-0'), /baseline/i);
  const lod1 = cloneManifest();
  lod1.tiles.find(t => t.id === 'il-beach-0-0').simulation.lod = 1;
  assert.throws(() => HT.adaptTerrainTile(southText, lod1, 'il-beach-0-0'), /LOD 0/i);
  const wrongBytes = cloneManifest();
  wrongBytes.tiles.find(t => t.id === 'il-beach-0-0').simulation.bytes += 1;
  assert.throws(() => HT.adaptTerrainTile(southText, wrongBytes, 'il-beach-0-0'), /byte length/i);
  const wrongSha = cloneManifest();
  wrongSha.tiles.find(t => t.id === 'il-beach-0-0').simulation.sha256 = 'a'.repeat(64);
  assert.throws(() => HT.adaptTerrainTile(southText, wrongSha, 'il-beach-0-0'), /file SHA-256/i);
  const wrongBounds = cloneManifest();
  wrongBounds.tiles.find(t => t.id === 'il-beach-0-0').bounds[0] += 20;
  assert.throws(() => HT.adaptTerrainTile(southText, wrongBounds, 'il-beach-0-0'), /alignment|bounds/i);
  const wrongSubset = cloneManifest();
  wrongSubset.tiles.find(t => t.id === 'il-beach-0-0').subsetSha256 = 'b'.repeat(64);
  assert.throws(() => HT.adaptTerrainTile(southText, wrongSubset, 'il-beach-0-0'), /subsetSha256/i);
  assert.throws(() => HT.adaptTerrainTile('not json', manifest, 'il-beach-0-0'), /byte length|JSON/i);

  let t = tamperedAdapt(raw => { raw.verticalDatum = 'EPSG:5703'; });
  assert.throws(() => HT.adaptTerrainTile(t.text, t.manifest, 'il-beach-0-0'), /vertical datum/i);
  t = tamperedAdapt(raw => { raw.horizontalCRS = 'EPSG:4326'; });
  assert.throws(() => HT.adaptTerrainTile(t.text, t.manifest, 'il-beach-0-0'), /horizontal CRS/i);
  t = tamperedAdapt(raw => { raw.cellSize = 40; });
  assert.throws(() => HT.adaptTerrainTile(t.text, t.manifest, 'il-beach-0-0'), /cellSize|alignment/i);
  t = tamperedAdapt(raw => { raw.cellType[0] = 0; raw.elevation[0] = 0; });
  assert.throws(() => HT.adaptTerrainTile(t.text, t.manifest, 'il-beach-0-0'), /No-data cell must have null/i);
  t = tamperedAdapt(raw => { raw.cellType[0] = 2; raw.elevation[0] = 176.2; });
  assert.throws(() => HT.adaptTerrainTile(t.text, t.manifest, 'il-beach-0-0'), /reservoir bed/i);
  t = tamperedAdapt(raw => { raw.origin[0] += 20; });
  assert.throws(() => HT.adaptTerrainTile(t.text, t.manifest, 'il-beach-0-0'), /alignment/i);
  assert.throws(() => HT.adaptTerrainTile(southText, cloneManifest(), 'bad', {}), /not available/i);
});

test('measured lake at rest stays at rest with open reservoir and closed-domain reference', () => {
  const open = HT.createMeasuredSimulation(adapted, H, {
    referenceLevelIgld85: 176, targetLevelIgld85: 176, riseRateMHour: 0,
    boundaryMode: 'reservoir', cfl: 0.45, maxSubsteps: 64, dtMax: 10
  });
  assert.equal(open.metadata.initialWetCells, 1704);
  assert.equal(open.metadata.initialVolume, 2746323.681640625);
  advance(open.sim, 120);
  const d = open.sim.diagnostics();
  let maxMom = 0, maxEtaErr = 0;
  for (let i = 0; i < open.sim.n; i++) {
    maxMom = Math.max(maxMom, Math.abs(open.sim.hu[i]), Math.abs(open.sim.hv[i]));
    if (adapted.activeMask[i] && open.sim.h[i] > 1e-9) {
      maxEtaErr = Math.max(maxEtaErr, Math.abs(adapted.bedLocalIgld85[i] + open.sim.h[i] - 176));
    }
  }
  assert.ok(maxMom < 1e-10, `open max momentum ${maxMom}`);
  assert.ok(maxEtaErr < 1e-9, `open surface error ${maxEtaErr}`);
  assert.ok(Math.abs(d.residual) < 1e-8, `open residual ${d.residual}`);
  assert.equal(d.wetCells, 1704);
  assert.equal(d.minDepth, 0);
  assert.equal(d.roundoffClipped, 0);
  assert.ok(Math.abs(d.boundaryIn) < 1e-6 && Math.abs(d.boundaryOut) < 1e-6);
  // The isolated below-level pocket behind no-data/high sill stays dry.
  const pocketIdx = (adapted.rows - 1 - 13) * adapted.cols + 24;
  assert.equal(adapted.activeMask[pocketIdx], 1);
  assert.equal(open.sim.h[pocketIdx], 0);
  // No water on no-data or reservoir cells.
  for (let i = 0; i < open.sim.n; i++) if (adapted.noDataMask[i] || adapted.reservoirMask[i]) assert.equal(open.sim.h[i], 0);

  const closed = HT.createMeasuredSimulation(adapted, H, {
    referenceLevelIgld85: 176, targetLevelIgld85: 176, riseRateMHour: 0,
    boundaryMode: 'closed', cfl: 0.45, maxSubsteps: 64, dtMax: 10
  });
  advance(closed.sim, 120);
  const cd = closed.sim.diagnostics();
  let closedMom = 0;
  for (let i = 0; i < closed.sim.n; i++) closedMom = Math.max(closedMom, Math.abs(closed.sim.hu[i]), Math.abs(closed.sim.hv[i]));
  assert.ok(closedMom < 1e-10);
  assert.ok(Math.abs(cd.residual) < 1e-9);
  assert.equal(cd.boundaryIn, 0);
  assert.equal(cd.boundaryOut, 0);
  assert.equal(cd.volume, cd.initialVolume);
  assert.equal(cd.wetCells, 1704);
  assert.ok(closed.sim.ledger().residual < 1e-9);
});

test('controlled hypothetical rise/fall changes wet area with conservative boundary ledger, no no-data crossing and deterministic replay', () => {
  const riseOpts = {
    referenceLevelIgld85: 176, targetLevelIgld85: 176.3, riseRateMHour: 0.6,
    boundaryMode: 'reservoir', cfl: 0.45, maxSubsteps: 64, dtMax: 10
  };
  const rise = HT.createMeasuredSimulation(adapted, H, riseOpts);
  advance(rise.sim, 1800);
  const rd = rise.sim.diagnostics();
  assert.ok(Math.abs(rd.elapsed - 1800) < 1e-6);
  assert.ok(rd.residual > -1e-6 && rd.residual < 1e-6, `rise residual ${rd.residual}`);
  assert.ok(rd.boundaryIn > 1e5, `expected boundary inflow, got ${rd.boundaryIn}`);
  assert.equal(rd.boundaryOut, 0);
  assert.ok(rd.wetCells > 1704, `expected wet growth, got ${rd.wetCells}`);
  assert.ok(rd.peakSpeed > 0.01);
  assert.ok(rd.minDepth >= 0);
  assert.ok(Math.abs(rd.reservoirLevel + 176 - 176.3) < 1e-9);
  assert.ok(Math.abs(rd.volume - (rd.initialVolume + rd.boundaryIn)) < 1e-6);
  for (let i = 0; i < rise.sim.n; i++) if (adapted.noDataMask[i]) assert.equal(rise.sim.h[i], 0);
  const diagRise = HT.diagnose(adapted, rise.sim, { boundaryMode: 'reservoir' });
  assert.ok(diagRise.flags.some(f => f.code === 'UNDER_RESOLVED_WET_DRY_FRONT'));
  assert.ok(diagRise.flags.some(f => f.code === 'CLOSED_LAND_WALLS'));
  assert.ok(!diagRise.flags.some(f => f.severity === 'error'));

  const riseAgain = HT.createMeasuredSimulation(adapted, H, riseOpts);
  advance(riseAgain.sim, 1800);
  assert.deepEqual(Array.from(riseAgain.sim.h), Array.from(rise.sim.h));
  assert.deepEqual(Array.from(riseAgain.sim.hu), Array.from(rise.sim.hu));
  assert.deepEqual(Array.from(riseAgain.sim.hv), Array.from(rise.sim.hv));
  assert.deepEqual(riseAgain.sim.diagnostics(), rd);

  const fall = HT.createMeasuredSimulation(adapted, H, {
    referenceLevelIgld85: 176, targetLevelIgld85: 175.7, riseRateMHour: 0.6,
    boundaryMode: 'reservoir', cfl: 0.45, maxSubsteps: 64, dtMax: 10
  });
  advance(fall.sim, 1800);
  const fd = fall.sim.diagnostics();
  assert.ok(Math.abs(fd.residual) < 1e-6, `fall residual ${fd.residual}`);
  assert.ok(fd.boundaryOut > 1e5, `expected boundary outflow, got ${fd.boundaryOut}`);
  assert.equal(fd.boundaryIn, 0);
  assert.ok(fd.wetCells < 1704, `expected wet recession, got ${fd.wetCells}`);
  assert.ok(fd.peakSpeed > 0.01);
  assert.ok(fd.minDepth >= 0);
  assert.ok(Math.abs(fd.reservoirLevel + 176 - 175.7) < 1e-9);
  assert.ok(Math.abs(fd.volume - (fd.initialVolume - fd.boundaryOut)) < 1e-6);
  for (let i = 0; i < fall.sim.n; i++) if (adapted.noDataMask[i]) assert.equal(fall.sim.h[i], 0);
});

test('disconnected active cells and no-data barriers stay isolated; closed target changes do not exchange water', () => {
  const nx = 8, ny = 2, n = nx * ny, dx = 1, dy = 1;
  const b = new Float64Array(n), h = new Float64Array(n), hu = new Float64Array(n), hv = new Float64Array(n);
  const active = new Uint8Array(n), res = new Uint8Array(n);
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const idx = j * nx + i;
      if (i === 0) res[idx] = 1;
      else if (i === 1 || i === 3) active[idx] = 1;
    }
  }
  // Left active column is connected to reservoir; column 3 is behind solid inactive barrier.
  for (let j = 0; j < ny; j++) h[j * nx + 1] = 1;
  const sim = H.createSimulation({
    nx, ny, dx, dy, b, h, hu, hv, activeMask: active, reservoirMask: res,
    reservoirLevel: t => 1 + 0.5 * Math.min(1, t), cfl: 0.4, maxSubsteps: 64
  });
  H.advanceTo(sim, 1.5, 100000);
  const d = sim.diagnostics();
  assert.ok(d.boundaryIn > 0);
  assert.ok(Math.abs(d.residual) < 1e-10);
  for (let j = 0; j < ny; j++) {
    assert.ok(sim.h[j * nx + 1] > 0);
    assert.equal(sim.h[j * nx + 3], 0, 'water crossed inactive barrier to disconnected active cell');
    assert.equal(sim.h[j * nx + 2], 0);
  }
  assert.throws(() => H.createSimulation({
    nx, ny, dx, dy, b, h: new Float64Array(n), hu, hv,
    activeMask: new Uint8Array(n).fill(1), reservoirMask: new Uint8Array(n).fill(1)
  }), /separate from active/i);

  const closed = HT.createMeasuredSimulation(adapted, H, {
    referenceLevelIgld85: 176, targetLevelIgld85: 176.4, riseRateMHour: 1.0,
    boundaryMode: 'closed', cfl: 0.45, maxSubsteps: 64, dtMax: 10
  });
  advance(closed.sim, 300);
  const cd = closed.sim.diagnostics();
  assert.ok(Math.abs(cd.residual) < 1e-8);
  assert.equal(cd.boundaryIn, 0);
  assert.equal(cd.boundaryOut, 0);
  assert.equal(cd.wetCells, 1704);
  assert.ok(cd.peakSpeed < 1e-9);
});

test('snapshot contract exposes bed/depth/surface/velocity/masks/elapsed/provenance and preserves null no-data', () => {
  const simWrap = HT.createMeasuredSimulation(adapted, H, {
    referenceLevelIgld85: 176, targetLevelIgld85: 176.2, riseRateMHour: 0.6,
    boundaryMode: 'reservoir', cfl: 0.45, maxSubsteps: 64, dtMax: 10
  });
  advance(simWrap.sim, 300);
  const snap = HT.buildSnapshot(adapted, simWrap.sim, {
    boundaryMode: 'reservoir', referenceLevelIgld85: 176, targetLevelIgld85: 176.2
  });
  assert.equal(snap.format, 'hiveterra-hydro-snapshot-v1');
  assert.equal(snap.grid.cols, 60);
  assert.equal(snap.grid.rows, 50);
  assert.equal(snap.grid.dx, 20);
  assert.equal(snap.grid.coreRowOrder, 'south-to-north');
  assert.equal(snap.vertical.localReferenceIgld85, 176);
  assert.equal(snap.vertical.mapping, HT.LOCAL_MAPPING);
  assert.equal(snap.source.tileId, 'il-beach-0-0');
  assert.equal(snap.source.fileSha256, '2eedd0e9f6d02f47baaa6c3700a4ec28d38c1ce63df34563d399cc4d0125f7d8');
  assert.equal(snap.source.subsetSha256, 'd9496095c942224550ba418aa02d05c44c31c5a46a34e326e020118eade43335');
  assert.equal(snap.source.checksumsVerified, true);
  assert.ok(snap.elapsedSimSeconds >= 300 - 1e-9);
  assert.equal(snap.states.bedIgld85.length, 3000);
  assert.equal(snap.states.depthMeters.length, 3000);
  assert.equal(snap.states.wetMask.length, 3000);
  assert.ok(snap.ledger && typeof snap.ledger.residual === 'number');
  assert.ok(snap.flags.some(f => f.code === 'UNDER_RESOLVED_WET_DRY_FRONT'));
  let wetCount = 0, noDataCount = 0, reservoirCount = 0;
  for (let i = 0; i < 3000; i++) {
    if (snap.states.noDataMask[i]) {
      noDataCount++;
      assert.equal(snap.states.bedIgld85[i], null);
      assert.equal(snap.states.bedLocal[i], null);
      assert.equal(snap.states.depthMeters[i], null);
      assert.equal(snap.states.surfaceElevationIgld85[i], null);
      assert.equal(snap.states.velocityEastU[i], null);
      assertEquals(snap.states.validMask[i], 0);
      assertEquals(snap.states.wetMask[i], 0);
    }
    if (snap.states.reservoirMask[i]) {
      reservoirCount++;
      assert.equal(typeof snap.states.bedIgld85[i], 'number');
      assert.equal(snap.states.validMask[i], 1);
      assert.equal(snap.states.wetMask[i], 0);
      assert.equal(snap.states.velocityEastU[i], 0);
    }
    if (snap.states.activeMask[i]) {
      assert.equal(typeof snap.states.bedIgld85[i], 'number');
      assert.ok(snap.states.depthMeters[i] >= 0);
      if (snap.states.wetMask[i]) {
        wetCount++;
        assert.ok(Math.abs(snap.states.surfaceElevationIgld85[i] - (snap.states.bedIgld85[i] + snap.states.depthMeters[i])) < 1e-12);
        if (adapted.noDataMask[i]) assert.fail('no-data cell cannot be wet');
      }
    }
  }
  assert.equal(noDataCount, 5);
  assert.equal(reservoirCount, 100);
  assert.ok(wetCount > 1704);
  let checkedVelocity = false;
  for (let i = 0; i < 3000; i++) {
    if (snap.states.activeMask[i] && snap.states.wetMask[i] && simWrap.sim.h[i] > 0) {
      assert.ok(Math.abs(snap.states.velocityEastU[i] - simWrap.sim.hu[i] / simWrap.sim.h[i]) < 1e-12);
      assert.ok(Math.abs(snap.states.velocityNorthV[i] - simWrap.sim.hv[i] / simWrap.sim.h[i]) < 1e-12);
      checkedVelocity = true;
      break;
    }
  }
  assert.equal(checkedVelocity, true);
});

function assertEquals(actual, expected) { assert.strictEqual(actual, expected); }

test('measured adapter rejects invalid levels/rates/modes and matches existing solver still-water trend qualitatively', () => {
  assert.throws(() => HT.buildHydroInput(adapted, { referenceLevelIgld85: 150 }), /referenceLevelIgld85/);
  assert.throws(() => HT.buildHydroInput(adapted, { targetLevelIgld85: 190 }), /targetLevelIgld85/);
  assert.throws(() => HT.buildHydroInput(adapted, { targetLevelIgld85: 176.2, riseRateMHour: 0 }), /positive rise\/fall rate/i);
  assert.throws(() => HT.buildHydroInput(adapted, { targetLevelIgld85: 176.2, riseRateMHour: 6 }), /riseRateMHour/);
  assert.throws(() => HT.buildHydroInput(adapted, { referenceLevelIgld85: 166, targetLevelIgld85: 166, riseRateMHour: 0 }), /no connected wet/i);
  assert.throws(() => HT.buildHydroInput(adapted, { boundaryMode: 'open-sesame' }), /boundaryMode/);
  assert.throws(() => HT.buildSnapshot(adapted, null), /required/i);
  assert.throws(() => HT.createMeasuredSimulation(adapted, null), /HydroCore/);

  // Existing stable redistribution solver matched at the same still-water reference level.
  const oldSim = Solver.createSimulation(southRaw, {
    cellSize: 20, mode: 'lake', targetLevel: 176, minDepth: 1e-4, maxDepth: 400,
    maxDt: 10, maxSubsteps: 20, exchange: 0.05, buildup: 0.05
  });
  oldSim.reset(176, 'lake');
  let oldWet = 0, oldVolume = 0;
  for (let i = 0; i < oldSim.depth.length; i++) {
    if (oldSim.depth[i] > 1e-6) { oldWet++; oldVolume += oldSim.depth[i] * 400; }
  }
  assert.equal(oldWet, 1704);
  assert.ok(Math.abs(oldVolume - 2746323.681640625) < 1e-6);
  // Measured shallow-water and synthetic #33 reference both preserve still-water equilibrium positivity/mass tightly.
  const synthetic = H.createTankSimulation('flat-still', { nx: 24, ny: 12 });
  H.advanceTo(synthetic, 2, 100000);
  const sd = synthetic.diagnostics();
  assert.ok(Math.abs(sd.residual) < 1e-12);
  assert.ok(sd.minDepth >= 0);
  assert.ok(Math.abs(sd.volume - sd.initialVolume) < 1e-12);
});
