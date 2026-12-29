#!/usr/bin/env node
// Reproducible quantitative benchmark for Mission 019 measured-terrain hydrodynamics.
// Zero dependencies; synthetic/hypothetical educational demonstration only.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..', '..');
const HT = require(path.join(ROOT, 'HiveTerra', 'hydro-terrain.js'));
const H = require(path.join(ROOT, 'HiveTerra', 'hydro-core.js'));
const Solver = require(path.join(ROOT, 'HiveTerra', 'solver.js'));

const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'HiveTerra/data/coastal-tiles/manifest.json'), 'utf8'));
const rawText = fs.readFileSync(path.join(ROOT, 'HiveTerra/data/lake-michigan-illinois-beach.json'), 'utf8');
const raw = JSON.parse(rawText);
const adapted = HT.adaptTerrainTile(rawText, manifest, 'il-beach-0-0');
const G = 9.81;

function maxMomentum(sim) {
  let max = 0;
  for (let i = 0; i < sim.n; i++) max = Math.max(max, Math.abs(sim.hu[i]), Math.abs(sim.hv[i]));
  return max;
}
function maxSurfaceError(sim, adapted, level) {
  let err = 0;
  for (let i = 0; i < sim.n; i++) {
    if (adapted.activeMask[i] === 1 && sim.h[i] > 1e-9) {
      err = Math.max(err, Math.abs(adapted.bedLocalIgld85[i] + sim.h[i] - level));
    }
  }
  return err;
}
function run(sim, target) { return H.advanceTo(sim, target, 200000); }
function noDataWetCells(sim, adapted) {
  let count = 0;
  for (let i = 0; i < sim.n; i++) if (adapted.noDataMask[i] && sim.h[i] > 0) count++;
  return count;
}

function syntheticReference() {
  const flat = H.createTankSimulation('flat-still', { nx: 24, ny: 12 });
  H.advanceTo(flat, 2, 100000);
  const flatDiag = flat.diagnostics();
  let flatMaxMom = 0;
  for (let i = 0; i < flat.n; i++) flatMaxMom = Math.max(flatMaxMom, Math.abs(flat.hu[i]), Math.abs(flat.hv[i]));
  // Standing-wave convergence from Mission 018 synthetic reference.
  const errors = [];
  for (const nx of [32, 64, 128]) {
    const ny = 4, width = 1, height = 1, dx = width / nx, dy = height / ny, n = nx * ny;
    const H0 = 1, A = 0.001, k = 2 * Math.PI;
    const b = new Float64Array(n), h = new Float64Array(n), hu = new Float64Array(n), hv = new Float64Array(n);
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) h[j * nx + i] = H0 + A * Math.cos(k * ((i + 0.5) * dx));
    const sim = H.createSimulation({ nx, ny, dx, dy, b, h, hu, hv, maxSubsteps: 256 });
    const c0 = Math.sqrt(G * H0), omega = k * c0, period = 2 * Math.PI / omega, T = period * 0.5;
    H.advanceTo(sim, T, 200000);
    let l2 = 0;
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const analytic = H0 + A * Math.cos(k * ((i + 0.5) * dx)) * Math.cos(omega * T);
      const err = sim.h[j * nx + i] - analytic;
      l2 += err * err;
    }
    errors.push({ nx, l2: Math.sqrt(l2 / n), residual: sim.diagnostics().residual });
  }
  return {
    flatStill: { elapsed: flatDiag.elapsed, residual: flatDiag.residual, maxMomentum: flatMaxMom, volume: flatDiag.volume, minDepth: flatDiag.minDepth },
    standingWaveConvergence: errors,
    standingWaveOrders: [Math.log2(errors[0].l2 / errors[1].l2), Math.log2(errors[1].l2 / errors[2].l2)]
  };
}

function existingSolverComparison(stillVolume, stillWet) {
  const oldSim = Solver.createSimulation(raw, {
    cellSize: 20, mode: 'lake', targetLevel: 176, minDepth: 1e-4, maxDepth: 400,
    maxDt: 10, maxSubsteps: 20, exchange: 0.05, buildup: 0.05
  });
  oldSim.reset(176, 'lake');
  let oldStillWet = 0, oldStillVolume = 0;
  for (let i = 0; i < oldSim.depth.length; i++) if (oldSim.depth[i] > 1e-6) { oldStillWet++; oldStillVolume += oldSim.depth[i] * 400; }
  oldSim.setTarget(176.3, 'lake');
  let guard = 0;
  while (oldSim.stats.elapsed < 1800 - 1e-9 && guard++ < 100000) {
    const before = oldSim.stats.elapsed;
    const d = oldSim.step(Math.min(10, 1800 - oldSim.stats.elapsed), 0.6);
    if (!(d > 0) || oldSim.stats.elapsed <= before) break;
  }
  let oldRiseWet = 0, oldRiseVolume = 0;
  for (let i = 0; i < oldSim.depth.length; i++) if (oldSim.depth[i] > 1e-6) { oldRiseWet++; oldRiseVolume += oldSim.depth[i] * 400; }
  return {
    stillWater: {
      shallowWetCells: stillWet, existingSolverWetCells: oldStillWet,
      shallowVolume: stillVolume, existingSolverVolume: oldStillVolume,
      volumeDifference: stillVolume - oldStillVolume
    },
    riseTo176_3At1800s: {
      shallowWetCells: null,
      existingSolverWetCells: oldRiseWet,
      existingSolverVolume: oldRiseVolume,
      existingSolverResidual: oldSim.massBalance(),
      note: 'Qualitative direction only: existing redistribution solver uses conservative face exchange with capped source cells; shallow-water uses hydrostatic depth-averaged momentum and reservoir-face HLL flux. Differences in equations/boundaries are expected; not real-world validation.'
    }
  };
}

const stillOpen = HT.createMeasuredSimulation(adapted, H, {
  referenceLevelIgld85: 176, targetLevelIgld85: 176, riseRateMHour: 0,
  boundaryMode: 'reservoir', cfl: 0.45, maxSubsteps: 64, dtMax: 10
});
run(stillOpen.sim, 120);
const so = stillOpen.sim.diagnostics();

const stillClosed = HT.createMeasuredSimulation(adapted, H, {
  referenceLevelIgld85: 176, targetLevelIgld85: 176, riseRateMHour: 0,
  boundaryMode: 'closed', cfl: 0.45, maxSubsteps: 64, dtMax: 10
});
run(stillClosed.sim, 120);
const sc = stillClosed.sim.diagnostics();

const t0 = Date.now();
const rise = HT.createMeasuredSimulation(adapted, H, {
  referenceLevelIgld85: 176, targetLevelIgld85: 176.3, riseRateMHour: 0.6,
  boundaryMode: 'reservoir', cfl: 0.45, maxSubsteps: 64, dtMax: 10
});
run(rise.sim, 1800);
const riseMs = Date.now() - t0;
const rd = rise.sim.diagnostics();

const fall = HT.createMeasuredSimulation(adapted, H, {
  referenceLevelIgld85: 176, targetLevelIgld85: 175.7, riseRateMHour: 0.6,
  boundaryMode: 'reservoir', cfl: 0.45, maxSubsteps: 64, dtMax: 10
});
run(fall.sim, 1800);
const fd = fall.sim.diagnostics();

const pocketIdx = (adapted.rows - 1 - 13) * adapted.cols + 24;
const snap = HT.buildSnapshot(adapted, rise.sim, { boundaryMode: 'reservoir', referenceLevelIgld85: 176, targetLevelIgld85: 176.3 });
const comparison = existingSolverComparison(so.volume, so.wetCells);
comparison.riseTo176_3At1800s.shallowWetCells = rd.wetCells;
comparison.riseTo176_3At1800s.shallowVolume = rd.volume;
comparison.riseTo176_3At1800s.shallowBoundaryIn = rd.boundaryIn;

const report = {
  format: 'hiveterra-measured-hydro-benchmark-v1',
  syntheticEducationalOnly: true,
  grid: {
    tileId: adapted.tileId, cols: adapted.cols, rows: adapted.rows, cellSize: adapted.cellSize,
    bounds: adapted.bounds, verticalDatum: adapted.verticalDatum, horizontalCRS: adapted.horizontalCRS,
    verticalMapping: adapted.vertical.mapping, counts: adapted.counts,
    checksums: adapted.checksums
  },
  stillWater: {
    openReservoir: {
      elapsed: so.elapsed, residual: so.residual, maxMomentum: maxMomentum(stillOpen.sim),
      maxSurfaceError: maxSurfaceError(stillOpen.sim, adapted, 176), wetCells: so.wetCells,
      boundaryIn: so.boundaryIn, boundaryOut: so.boundaryOut, minDepth: so.minDepth
    },
    closedReference: {
      elapsed: sc.elapsed, residual: sc.residual, maxMomentum: maxMomentum(stillClosed.sim),
      wetCells: sc.wetCells, boundaryIn: sc.boundaryIn, boundaryOut: sc.boundaryOut, minDepth: sc.minDepth,
      volumeEqualsInitial: sc.volume === sc.initialVolume
    },
    isolatedBelowLevelPocketDepth: stillClosed.sim.h[pocketIdx]
  },
  controlledRise: {
    elapsed: rd.elapsed, targetLevelIgld85: 176.3, prescribedReservoirLevelIgld85: rd.reservoirLevel + 176,
    initialWetCells: rise.metadata.initialWetCells, wetCells: rd.wetCells, wetDelta: rd.wetCells - rise.metadata.initialWetCells,
    initialVolume: rd.initialVolume, volume: rd.volume, boundaryIn: rd.boundaryIn, boundaryOut: rd.boundaryOut,
    residual: rd.residual, minDepth: rd.minDepth, peakSpeed: rd.peakSpeed, lastDt: rd.lastDt,
    lastCfl: rd.lastCfl, cflLimit: rd.cflLimit, noDataWetCells: noDataWetCells(rise.sim, adapted),
    roundoffClipped: rd.roundoffClipped, unstable: rd.unstable, nodeMs: riseMs
  },
  controlledFall: {
    elapsed: fd.elapsed, targetLevelIgld85: 175.7, prescribedReservoirLevelIgld85: fd.reservoirLevel + 176,
    initialWetCells: fall.metadata.initialWetCells, wetCells: fd.wetCells, wetDelta: fd.wetCells - fall.metadata.initialWetCells,
    initialVolume: fd.initialVolume, volume: fd.volume, boundaryIn: fd.boundaryIn, boundaryOut: fd.boundaryOut,
    residual: fd.residual, minDepth: fd.minDepth, peakSpeed: fd.peakSpeed, noDataWetCells: noDataWetCells(fall.sim, adapted),
    roundoffClipped: fd.roundoffClipped, unstable: fd.unstable
  },
  flags: HT.diagnose(adapted, rise.sim, { boundaryMode: 'reservoir' }).flags,
  snapshotContract: {
    format: snap.format,
    elapsedSimSeconds: snap.elapsedSimSeconds,
    arrayLength: snap.states.depthMeters.length,
    noDataBedNull: snap.states.bedIgld85.filter((v, i) => snap.states.noDataMask[i] && v === null).length,
    wetMaskCount: snap.states.wetMask.reduce((a, b) => a + b, 0),
    provenanceIncluded: Boolean(snap.provenance && snap.source && snap.source.checksumsVerified)
  },
  syntheticReference33: syntheticReference(),
  existingSolverQualitativeComparison: comparison,
  bounds: {
    maxCells: H.MAX_CELLS, measuredCells: adapted.cols * adapted.rows,
    note: 'Bounded CPU-first prototype; measured survey uses actual fixed 20 m cells; refinement evidence from synthetic #33 reference; no GPU acceleration.'
  }
};
console.log(JSON.stringify(report, null, 2));
