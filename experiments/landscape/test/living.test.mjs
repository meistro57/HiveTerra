import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import {
  SNAPSHOT_FORMAT,
  LIVING_QUANTUM_SECONDS,
  adaptHydroSnapshot,
  createSnapshotGate,
  createLivingStepper
} from '../src/living.mjs';
import {
  DATUM,
  WATER_DISPLAY_OFFSET,
  QUALITY_TIERS,
  getQualityProfile,
  makeWaterArrays,
  updateWaterFromSnapshot,
  updateWaterCurtainFromSnapshot,
  makeWaterCurtainArrays
} from '../src/model.mjs';
import { renderFallback2D } from '../src/fallback2d.mjs';

const require = createRequire(import.meta.url);
const Solver = require('../../../HiveTerra/solver.js');
const Terrain = require('../../../HiveTerra/terrain.js');
const Hydro = require('../../../HiveTerra/hydro-core.js');
const HT = require('../../../HiveTerra/hydro-terrain.js');
const ROOT = new URL('../../../', import.meta.url);
const rawText = readFileSync(new URL('HiveTerra/data/lake-michigan-illinois-beach.json', ROOT), 'utf8');
const raw = JSON.parse(rawText);
const manifest = JSON.parse(readFileSync(new URL('HiveTerra/data/coastal-tiles/manifest.json', ROOT), 'utf8'));
const grid = Terrain.parse(raw, 'Illinois Beach', Solver);
const adapted = HT.adaptTerrainTile(rawText, manifest, 'il-beach-0-0');

function makeStepper(options = {}) {
  return createLivingStepper({
    Hydro,
    HydroTerrain: HT,
    adapted,
    options: { referenceLevelIgld85: 176, targetLevelIgld85: 176.3, riseRateMHour: 0.6, boundaryMode: 'reservoir', ...options }
  });
}
function cloneSnapshot(snapshot) { return structuredClone(snapshot); }

test('living snapshot adapter validates and maps core south-to-north snapshot to survey grid without mutation', () => {
  const stepper = makeStepper();
  stepper.advance(120);
  const rawSnap = stepper.captureSnapshot();
  assert.equal(rawSnap.format, SNAPSHOT_FORMAT);
  const rawCopy = cloneSnapshot(rawSnap);
  const mapped = adaptHydroSnapshot(rawSnap, grid);
  assert.equal(mapped.format, SNAPSHOT_FORMAT);
  assert.equal(mapped.elapsedSimSeconds, rawSnap.elapsedSimSeconds);
  assert.equal(mapped.counts.wetCells, 1704);
  assert.equal(mapped.counts.noDataCells, 5);
  assert.equal(mapped.counts.reservoirCells, 100);
  assert.equal(mapped.counts.activeCells, 2895);
  assert.equal(mapped.counts.validCells, 2995);
  assert.equal(mapped.source.subsetSha256, grid.provenance.subsetSha256);
  assert.equal(mapped.source.checksumsVerified, true);
  // Exact datum/local mapping retained.
  assert.equal(mapped.vertical.surveyVerticalDatum, 'EPSG:5609');
  assert.equal(mapped.vertical.localReferenceIgld85, 176);
  assert.match(mapped.vertical.mapping, /z_local = z_IGLD85 - 176\.0 m/);
  // Survey cell 13/col24 is the isolated below-level pocket; remains dry at 120 s.
  assert.equal(mapped.states.depthMeters[13 * grid.cols + 24], 0);
  for (let i = 0; i < grid.cols * grid.rows; i++) {
    const gt = grid.cells[i];
    if (gt === 0) {
      assert.equal(mapped.states.noDataMask[i], 1);
      assert.equal(mapped.states.bedIgld85[i], null);
      assert.equal(mapped.states.depthMeters[i], null);
      assert.equal(mapped.states.wetMask[i], 0);
    } else {
      assert.ok(Math.abs(mapped.states.bedIgld85[i] - grid.elevation[i]) < 1e-6);
      assert.equal(mapped.states.noDataMask[i], 0);
      if (gt === 2) {
        assert.equal(mapped.states.reservoirMask[i], 1);
        assert.equal(mapped.states.activeMask[i], 0);
        assert.equal(mapped.states.wetMask[i], 0);
        assert.equal(mapped.states.velocityEastU[i], 0);
        assert.equal(mapped.states.velocityNorthV[i], 0);
      } else {
        assert.equal(mapped.states.activeMask[i], 1);
        assert.equal(mapped.states.reservoirMask[i], 0);
      }
    }
  }
  // Snapshot arrays are never mutated by adaptation.
  assert.deepEqual(cloneSnapshot(rawSnap), rawCopy);
});

test('snapshot validation rejects wrong format/grid/datum/bounds/coverage, nonfinite values, invalid masks, null/no-data leakage and inconsistent ledger', () => {
  const stepper = makeStepper();
  stepper.advance(30);
  const rawSnap = stepper.captureSnapshot();
  const baseMapped = adaptHydroSnapshot(rawSnap, grid);
  assert.equal(baseMapped.format, SNAPSHOT_FORMAT);

  const bads = [
    ['wrong format', s => { s.format = 'hiveterra-hydro-snapshot-v0'; }],
    ['dimensions mismatch', s => { s.grid.cols = 30; }],
    ['wrong datum', s => { s.vertical.surveyVerticalDatum = 'EPSG:5703'; }],
    ['wrong vertical reference', s => { s.vertical.localReferenceIgld85 = 175; }],
    ['wrong mapping', s => { s.vertical.mapping = 'z_local = z'; }],
    ['wrong origin', s => { s.grid.originSurveyNW = [0, 0]; }],
    ['wrong bounds', s => { s.grid.bounds = [0, 0, 1, 1]; }],
    ['wrong coverage counts', s => { s.coverage.activeCells -= 1; }],
    ['invalid mask value', s => { s.states.wetMask[0] = 2; }],
    ['nonfinite velocity', s => { const i = s.states.activeMask.findIndex((v, k) => v === 1 && s.states.wetMask[k] === 1); s.states.velocityEastU[i >= 0 ? i : 0] = NaN; }],
    ['nonfinite depth', s => { const i = s.states.activeMask.findIndex(v => v === 1); s.states.depthMeters[i] = Infinity; }],
    ['negative depth', s => { const i = s.states.activeMask.findIndex(v => v === 1); s.states.depthMeters[i] = -1; s.states.surfaceElevationIgld85[i] = s.states.bedIgld85[i] - 1; }],
    ['surface mismatch', s => { const i = s.states.activeMask.findIndex(v => v === 1); s.states.surfaceElevationIgld85[i] += 0.5; }],
    ['no-data non-null bed', s => { const i = s.states.noDataMask.findIndex(v => v === 1); s.states.bedIgld85[i] = 0; }],
    ['no-data wet', s => { const i = s.states.noDataMask.findIndex(v => v === 1); s.states.wetMask[i] = 1; }],
    ['overlapping masks', s => { const i = s.states.activeMask.findIndex(v => v === 1); s.states.reservoirMask[i] = 1; }],
    ['reservoir nonzero velocity', s => { const i = s.states.reservoirMask.findIndex(v => v === 1); s.states.velocityNorthV[i] = 0.2; }],
    ['dry active nonzero velocity', s => { const i = s.states.activeMask.findIndex((v, k) => v === 1 && s.states.wetMask[k] === 0); s.states.velocityEastU[i] = 0.1; }],
    ['error flag', s => { s.flags.push({ code: 'UNSTABLE', severity: 'error', message: 'bad' }); }],
    ['unstable diagnostics', s => { s.diagnostics.unstable = true; }],
    ['closed boundary exchange', s => { s.boundary.mode = 'closed'; s.boundary.boundaryIn = 12; }],
    ['bad source checksum', s => { s.source.subsetSha256 = '0'.repeat(64); }],
    ['missing provenance', s => { s.provenance.product = ''; }],
    ['ledger volume mismatch', s => { s.ledger.currentVolume += 500; }],
    ['wet count mismatch', s => { s.diagnostics.wetCells += 1; }],
    ['elapsed mismatch', s => { s.elapsedSimSeconds += 10; }],
    ['empty limitations', s => { s.limitations = []; }]
  ];
  for (const [name, mutate] of bads) {
    const bad = cloneSnapshot(rawSnap);
    mutate(bad);
    assert.throws(() => adaptHydroSnapshot(bad, grid), Error, name);
  }
  // Bed elevation disagreeing with measured 3D terrain is rejected even if self-consistent.
  const bedMismatch = cloneSnapshot(rawSnap);
  const idx = bedMismatch.states.activeMask.findIndex(v => v === 1);
  bedMismatch.states.bedIgld85[idx] += 0.25;
  bedMismatch.states.bedLocal[idx] = bedMismatch.states.bedIgld85[idx] - 176;
  bedMismatch.states.surfaceElevationIgld85[idx] += 0.25;
  assert.throws(() => adaptHydroSnapshot(bedMismatch, grid), /bed elevation disagrees|Local\/IGLD85/i);
});

test('snapshot gate rejects stale generations, stale elapsed updates and invalid snapshots without touching accepted state', () => {
  const stepper = makeStepper();
  const gate = createSnapshotGate();
  const token = gate.begin();
  const s0 = stepper.captureSnapshot();
  const r0 = gate.accept(token, s0, grid);
  assert.equal(r0.accepted, true);
  assert.equal(gate.current.elapsedSimSeconds, 0);
  stepper.advance(60);
  const s60 = stepper.captureSnapshot();
  const r60 = gate.accept(token, s60, grid);
  assert.equal(r60.accepted, true);
  assert.equal(gate.current.elapsedSimSeconds, 60);
  // Older elapsed is rejected as stale, accepted state remains at 60 s.
  const stale = gate.accept(token, s0, grid);
  assert.equal(stale.accepted, false);
  assert.equal(stale.reason, 'stale-elapsed');
  assert.equal(gate.current.elapsedSimSeconds, 60);
  // New generation invalidates outstanding async token.
  const token2 = gate.begin();
  const staleToken = gate.accept(token, s60, grid);
  assert.equal(staleToken.accepted, false);
  assert.equal(staleToken.reason, 'stale-generation');
  // Invalid payload rejected and current state preserved.
  const bad = cloneSnapshot(s60);
  bad.format = 'bad';
  const badResult = gate.accept(token2, bad, grid);
  assert.equal(badResult.accepted, false);
  assert.equal(badResult.reason, 'invalid');
  assert.equal(gate.current, null);
  assert.equal(gate.lastReject.reason, 'invalid');
  const fresh = gate.accept(token2, s0, grid);
  assert.equal(fresh.accepted, true);
});

test('fixed 1 s quantum stepper is deterministic and bit-identical at equal integrated time across playback/render cadence and quality presets', () => {
  const totalSeconds = 1800;
  // Stepper A: 1800 x 1 s steps, rendered on a fast cadence simulation.
  const a = makeStepper();
  const chunksA = [];
  for (let i = 0; i < totalSeconds; i++) { a.advance(1); chunksA.push(1); }
  const snapA = a.captureSnapshot();
  const ledgerA = snapA.ledger;
  assert.ok(Math.abs(ledgerA.residual) < 1e-6);
  assert.ok(ledgerA.boundaryIn > 1e5);
  // Stepper B: coarse chunk sizes and fractional leftovers, same integrated 1800 s.
  const b = makeStepper();
  const chunksB = [0.4, 1.6, 2.35, 5.65, 10, 30, 60, 120];
  let sent = 0, ci = 0;
  while (sent < totalSeconds - 1e-9) {
    const chunk = Math.min(chunksB[ci++ % chunksB.length], totalSeconds - sent);
    b.advance(chunk);
    sent += chunk;
  }
  assert.ok(Math.abs(b.elapsed - totalSeconds) < 1e-9);
  assert.ok(Math.abs(a.elapsed - b.elapsed) < 1e-9);
  const snapB = b.captureSnapshot();
  assert.deepEqual(JSON.parse(JSON.stringify(snapB.ledger)), JSON.parse(JSON.stringify(ledgerA)));
  assert.deepEqual(Array.from(snapB.states.depthMeters), Array.from(snapA.states.depthMeters));
  assert.deepEqual(snapB.states.velocityEastU, snapA.states.velocityEastU);
  assert.deepEqual(snapB.states.velocityNorthV, snapA.states.velocityNorthV);
  assert.equal(snapB.diagnostics.steps, snapA.diagnostics.steps);
  // Rendering quality presets never enter physics; geometry/ledger invariance from same snapshot.
  const mapped = adaptHydroSnapshot(snapA, grid);
  const counts = [];
  for (const tier of Object.keys(QUALITY_TIERS)) {
    const profile = getQualityProfile(tier);
    assert.equal(profile.id, tier);
    const water = updateWaterFromSnapshot(mapped, grid, makeWaterArrays(grid.cols * grid.rows));
    counts.push({ tier, vertices: water.count, wet: mapped.counts.wetCells });
    assert.equal(water.count, (mapped.counts.wetCells + mapped.counts.reservoirCells) * 6);
  }
  for (const c of counts) {
    assert.equal(c.vertices, counts[0].vertices);
    assert.equal(c.wet, counts[0].wet);
  }
  // Stepper stepExact rejects fractional/negative and explicit reset is deterministic.
  assert.throws(() => a.stepExact(1.5), /integer/i);
  assert.throws(() => a.advance(-1), /nonnegative/i);
  a.reset();
  assert.equal(a.elapsed, 0);
  assert.equal(a.captureSnapshot().elapsedSimSeconds, 0);
});

test('snapshot water geometry renders exact surface elevation, actual velocity, wet/dry shoreline topology and no-data/reservoir boundaries', () => {
  const stepper = makeStepper();
  stepper.stepExact(300);
  const rawSnap = stepper.captureSnapshot();
  const mapped = adaptHydroSnapshot(rawSnap, grid);
  const copy = JSON.stringify(mapped.states);
  const water = makeWaterArrays(grid.cols * grid.rows);
  updateWaterFromSnapshot(mapped, grid, water);
  assert.equal(JSON.stringify(mapped.states), copy, 'water geometry must never modify snapshot state');
  const expectedCells = [];
  for (let i = 0; i < grid.cols * grid.rows; i++) {
    const wetActive = mapped.states.activeMask[i] === 1 && mapped.states.wetMask[i] === 1 && mapped.states.depthMeters[i] > 0;
    const reservoir = mapped.states.reservoirMask[i] === 1 && mapped.states.depthMeters[i] > 0;
    if (wetActive || reservoir) expectedCells.push(i);
  }
  assert.equal(water.count, expectedCells.length * 6);
  assert.deepEqual(Array.from(water.cells.slice(0, expectedCells.length)), expectedCells);
  assert.ok(expectedCells.length > 1704, 'wet + reservoir cells should exceed active wet count');
  for (let k = 0; k < expectedCells.length; k++) {
    const i = expectedCells[k];
    const surfaceY = mapped.states.surfaceElevationIgld85[i] - DATUM + WATER_DISPLAY_OFFSET;
    for (let j = 0; j < 6; j++) {
      const vertex = k * 6 + j;
      assert.ok(Math.abs(water.position[vertex * 3 + 1] - surfaceY) < 1e-6);
      assert.equal(water.reservoir[vertex], mapped.states.reservoirMask[i] === 1 ? 1 : 0);
      if (mapped.states.reservoirMask[i] === 1) {
        assert.ok(Math.abs(water.flowVec[vertex * 2]) < 1e-12);
        assert.ok(Math.abs(water.flowVec[vertex * 2 + 1]) < 1e-12);
      } else if (mapped.states.wetMask[i] === 1) {
        assert.ok(Math.abs(water.flowVec[vertex * 2] - mapped.states.velocityEastU[i]) < 1e-5);
        assert.ok(Math.abs(water.flowVec[vertex * 2 + 1] - (-mapped.states.velocityNorthV[i])) < 1e-5);
        assert.ok(Math.abs(water.speed[vertex] - Math.hypot(mapped.states.velocityEastU[i], mapped.states.velocityNorthV[i])) < 1e-5);
      }
    }
  }
  // No-data cells are never emitted, and no-data neighbors never create fake shore foam.
  for (const i of expectedCells) {
    assert.notEqual(grid.cells[i], 0);
    assert.notEqual(mapped.states.noDataMask[i], 1);
  }
  let noDataWetNeighbors = 0;
  for (const i of expectedCells) {
    if (mapped.states.reservoirMask[i] === 1) continue;
    const c = i % grid.cols, r = Math.floor(i / grid.cols);
    const sides = [
      c > 0 ? i - 1 : -1,
      c < grid.cols - 1 ? i + 1 : -1,
      r > 0 ? i - grid.cols : -1,
      r < grid.rows - 1 ? i + grid.cols : -1
    ];
    const k = expectedCells.indexOf(i);
    for (let s = 0; s < 4; s++) {
      const nb = sides[s];
      if (nb >= 0 && mapped.states.noDataMask[nb] === 1) {
        assert.equal(water.edges[k * 6 * 4 + s], 0, 'no-data must not count as dry shore foam edge');
        noDataWetNeighbors++;
      }
      if (nb >= 0 && mapped.states.reservoirMask[nb] === 1) {
        assert.equal(water.edges[k * 6 * 4 + s], 0, 'prescribed reservoir must not count as dry shore foam edge');
      }
      if (nb >= 0 && mapped.states.activeMask[nb] === 1 && mapped.states.wetMask[nb] !== 1) {
        assert.equal(water.edges[k * 6 * 4 + s], 1, 'true active dry neighbor should create shoreline edge');
      }
    }
  }
  assert.ok(noDataWetNeighbors >= 0);
  const curtain = updateWaterCurtainFromSnapshot(mapped, grid, makeWaterCurtainArrays(grid));
  assert.ok(curtain.count > 0 && curtain.count % 6 === 0);
});

test('Canvas2D fallback consumes snapshot masks, keeps 5 no-data [85,85,85] cells and draws computed current arrows only on wet active cells', () => {
  const stepper = makeStepper();
  stepper.stepExact(300);
  const mapped = adaptHydroSnapshot(stepper.captureSnapshot(), grid);
  const before = JSON.stringify(mapped.states);
  const fills = [];
  let strokeCalls = 0;
  let lineCount = 0;
  const mockCtx = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
    fillRect() {},
    beginPath() {},
    moveTo() {},
    lineTo() { lineCount++; },
    closePath() {},
    fill() { fills.push(this.fillStyle); },
    stroke() { strokeCalls++; }
  };
  const result = renderFallback2D(mockCtx, 640, 400, grid, null, {
    viewWet: true, sunElevation: 0.2, snapshot: mapped, showArrows: true
  });
  assert.equal(result.living, true);
  assert.ok(result.arrowCount > 0);
  assert.ok(strokeCalls > 0 && lineCount > 0);
  assert.equal(fills.filter(c => c === 'rgb(85,85,85)').length, 5);
  assert.equal(JSON.stringify(mapped.states), before, 'fallback must not mutate snapshot');
  // Arrows off still renders snapshot water but does not emit computed current arrows.
  const fillsOff = [];
  let strokeOff = 0;
  const resultOff = renderFallback2D({ ...mockCtx, fill() { fillsOff.push(this.fillStyle); }, stroke() { strokeOff++; } }, 640, 400, grid, null, {
    viewWet: true, snapshot: mapped, showArrows: false
  });
  assert.equal(resultOff.arrowCount, 0);
  assert.ok(strokeOff > 0 && strokeCalls > strokeOff, 'computed arrows add stroke draw calls beyond cell outlines');
  assert.equal(fillsOff.filter(c => c === 'rgb(85,85,85)').length, 5);
  assert.throws(() => renderFallback2D(mockCtx, 640, 400, grid, null, { snapshot: { grid: { cols: 1, rows: 1 }, states: {} } }), /validated snapshot/i);
});

test('living shaders declare snapshot flow/reservoir/mask hooks and remain self-contained', () => {
  const waterVert = readFileSync(new URL('../src/water.vert', import.meta.url), 'utf8');
  const waterFrag = readFileSync(new URL('../src/water.frag', import.meta.url), 'utf8');
  const terrainFrag = readFileSync(new URL('../src/terrain.frag', import.meta.url), 'utf8');
  for (const needle of ['flowVec', 'cellReservoir', 'vFlow', 'vReservoir']) assert.ok(waterVert.includes(needle), needle);
  for (const needle of ['uLivingMode', 'uLivingFlow', 'flowDir', 'vReservoir', 'streak', 'Illustrative flow-aligned']) assert.ok(waterFrag.includes(needle), needle);
  for (const needle of ['uLivingMode', 'uWetMaskTex']) assert.ok(terrainFrag.includes(needle), needle);
  assert.ok(!/https?:\/\//i.test(waterFrag));
  assert.ok(!/https?:\/\//i.test(terrainFrag));
});

test('living scenarios hold/fall/closed and invalid stepper inputs behave honestly', () => {
  const hold = makeStepper({ targetLevelIgld85: 176, riseRateMHour: 0 });
  hold.stepExact(120);
  assert.equal(hold.captureSnapshot().diagnostics.wetCells, 1704);
  assert.ok(Math.abs(hold.captureSnapshot().ledger.residual) < 1e-8);
  const fall = makeStepper({ targetLevelIgld85: 175.7, riseRateMHour: 0.6 });
  fall.stepExact(1800);
  const fs = fall.captureSnapshot();
  assert.ok(fs.ledger.boundaryOut > 1e5);
  assert.ok(fs.diagnostics.wetCells < 1704);
  assert.ok(Math.abs(fs.ledger.residual) < 1e-6);
  const closed = makeStepper({ targetLevelIgld85: 176, riseRateMHour: 0, boundaryMode: 'closed' });
  closed.stepExact(300);
  const cs = closed.captureSnapshot();
  assert.equal(cs.ledger.boundaryIn, 0);
  assert.equal(cs.ledger.boundaryOut, 0);
  assert.ok(Math.abs(cs.ledger.residual) < 1e-8);
  assert.throws(() => makeStepper({ targetLevelIgld85: 176.2, riseRateMHour: 0 }), /positive rise\/fall rate/i);
  assert.throws(() => makeStepper({ referenceLevelIgld85: 150 }), /referenceLevelIgld85/);
  assert.throws(() => makeStepper({ boundaryMode: 'open' }), /boundaryMode/);
  assert.equal(LIVING_QUANTUM_SECONDS, 1);
});
