#!/usr/bin/env node
// Reproducible quantitative benchmarks for the Mission 018 hydrodynamics core.
// Pure Node, zero dependencies. Synthetic educational verification only.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const H = require(path.join(here, '..', '..', 'HiveTerra', 'hydro-core.js'));
const G = 9.81;

function slopedLakeAtRest() {
  const nx = 40, ny = 20, dx = 1 / nx, dy = 1 / ny, n = nx * ny;
  const b = new Float64Array(n), h = new Float64Array(n), hu = new Float64Array(n), hv = new Float64Array(n);
  const eta = 1.1;
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const x = (i + 0.5) * dx, y = (j + 0.5) * dy, idx = j * nx + i;
    b[idx] = 0.35 + 0.25 * Math.sin(2 * Math.PI * x) + 0.12 * Math.cos(2 * Math.PI * y) + 0.2 * x;
    h[idx] = Math.max(0, eta - b[idx]);
  }
  const sim = H.createSimulation({ nx, ny, dx, dy, b, h, hu, hv, maxSubsteps: 256 });
  H.advanceTo(sim, 2.0, 200000);
  let maxMomentum = 0, maxSurfaceError = 0;
  for (let i = 0; i < n; i++) {
    maxMomentum = Math.max(maxMomentum, Math.abs(sim.hu[i]), Math.abs(sim.hv[i]));
    if (sim.h[i] > 1e-9) maxSurfaceError = Math.max(maxSurfaceError, Math.abs(sim.b[i] + sim.h[i] - eta));
  }
  const d = sim.diagnostics();
  return { nx, ny, elapsed: d.elapsed, residual: d.residual, maxMomentum, maxSurfaceError, minDepth: d.minDepth };
}

function standingWave(nx, ny, endFactor) {
  const width = 1, height = 1, dx = width / nx, dy = height / ny, n = nx * ny;
  const H0 = 1, A = 0.001, k = 2 * Math.PI / width;
  const c0 = Math.sqrt(G * H0), omega = k * c0, period = 2 * Math.PI / omega;
  const b = new Float64Array(n), h = new Float64Array(n), hu = new Float64Array(n), hv = new Float64Array(n);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const x = (i + 0.5) * dx;
    h[j * nx + i] = H0 + A * Math.cos(k * x);
  }
  const sim = H.createSimulation({ nx, ny, dx, dy, b, h, hu, hv, maxSubsteps: 256 });
  const T = period * endFactor;
  H.advanceTo(sim, T, 200000);
  const cosw = Math.cos(omega * T);
  let l2 = 0, mirror = 0;
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const x = (i + 0.5) * dx;
    const analytic = H0 + A * Math.cos(k * x) * cosw;
    const err = sim.h[j * nx + i] - analytic;
    l2 += err * err;
    mirror = Math.max(mirror, Math.abs(sim.h[j * nx + i] - sim.h[j * nx + (nx - 1 - i)]));
  }
  return {
    nx, ny, dx, l2: Math.sqrt(l2 / n), mirrorError: mirror,
    period, elapsed: T, residual: sim.diagnostics().residual
  };
}

function waveSpeedAndSymmetry() {
  const probe = standingWave(64, 4, 0.000001); // create base object only
  // Fresh simulation for zero-crossing period measurement.
  const nx = 64, ny = 4, width = 1, height = 1, dx = width / nx, dy = height / ny, n = nx * ny;
  const H0 = 1, A = 0.001, k = 2 * Math.PI / width, c0 = Math.sqrt(G * H0), omega = k * c0, period = 2 * Math.PI / omega;
  const b = new Float64Array(n), h = new Float64Array(n), hu = new Float64Array(n), hv = new Float64Array(n);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) h[j * nx + i] = H0 + A * Math.cos(k * ((i + 0.5) * dx));
  const sim = H.createSimulation({ nx, ny, dx, dy, b, h, hu, hv, maxSubsteps: 256 });
  const crossings = [];
  let prev = sim.h[0] - H0, prevT = 0;
  for (let step = 1; step <= 150; step++) {
    H.advanceTo(sim, period * 1.5 * (step / 150), 200000);
    const val = sim.h[0] - H0;
    if (prev !== 0 && val !== 0 && Math.sign(prev) !== Math.sign(val)) {
      const span = sim.stats.elapsed - prevT;
      crossings.push(prevT + span * (Math.abs(prev) / (Math.abs(prev) + Math.abs(val))));
    }
    prev = val;
    prevT = sim.stats.elapsed;
  }
  const measuredPeriod = crossings[2] - crossings[0];
  const waveSpeed = width / measuredPeriod;
  return {
    points: crossings.length,
    analyticPeriod: period,
    measuredPeriod,
    periodRelativeError: Math.abs(measuredPeriod - period) / period,
    analyticWaveSpeed: c0,
    measuredWaveSpeed: waveSpeed,
    waveSpeedRelativeError: Math.abs(waveSpeed - c0) / c0,
    unperturbedProbeSanity: probe.period > 0
  };
}

function ritter(nx, ny = 2) {
  const width = 2, height = 1, dx = width / nx, dy = height / ny, n = nx * ny;
  const H0 = 0.5, tEnd = 0.15, xdam = width / 2, c0 = Math.sqrt(G * H0);
  const b = new Float64Array(n), h = new Float64Array(n), hu = new Float64Array(n), hv = new Float64Array(n);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const x = (i + 0.5) * dx;
    h[j * nx + i] = x < xdam ? H0 : 0;
  }
  const sim = H.createSimulation({ nx, ny, dx, dy, b, h, hu, hv, maxSubsteps: 256 });
  H.advanceTo(sim, tEnd, 200000);
  const exact = x => {
    const s = (x - xdam) / tEnd;
    if (x < xdam - c0 * tEnd) return H0;
    if (x > xdam + 2 * c0 * tEnd) return 0;
    const v = 2 * c0 - s;
    return v > 0 ? v * v / (9 * G) : 0;
  };
  let l1 = 0, front = 0, minH = Infinity;
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const x = (i + 0.5) * dx;
    const hv = sim.h[j * nx + i];
    minH = Math.min(minH, hv);
    l1 += Math.abs(hv - exact(x)) * dx * dy;
    if (hv > 1e-6) front = Math.max(front, x);
  }
  const analyticVolume = H0 * xdam * height;
  const d = sim.diagnostics();
  const frontExact = xdam + 2 * c0 * tEnd;
  return {
    nx, ny, dx, tEnd,
    normalizedL1: l1 / analyticVolume,
    front, frontExact, frontErrorMeters: front - frontExact,
    analyticVolume, simulatedVolume: d.volume,
    volumeResidual: d.residual, minDepth: minH, peakSpeed: d.peakSpeed,
    maxCflObserved: d.maxCflObserved, roundoffClipped: d.roundoffClipped
  };
}

const standingWaveConvergence = [32, 64, 128].map(nx => standingWave(nx, 4, 0.5));
const convergenceOrders = [];
for (let i = 1; i < standingWaveConvergence.length; i++) {
  convergenceOrders.push(Math.log2(standingWaveConvergence[i - 1].l2 / standingWaveConvergence[i].l2));
}
const ritterCases = [60, 120, 240].map(nx => ritter(nx, 2));

const sill = H.createTankSimulation('sill-overflow', { nx: 80, ny: 12 });
const sillInitial = sill.diagnostics();
H.advanceTo(sill, 4.0, 200000);
const sillFinal = sill.diagnostics();
let sillRightWet = 0;
for (let j = 0; j < sill.ny; j++) for (let i = Math.floor(sill.nx * 0.63); i < sill.nx; i++) if (sill.h[j * sill.nx + i] > sill.wetTolerance) sillRightWet++;

const beach = H.createTankSimulation('shallow-beach', { nx: 80, ny: 20 });
const beachInitial = beach.diagnostics();
H.advanceTo(beach, 1.2, 200000);
const beachFinal = beach.diagnostics();

const report = {
  format: 'hiveterra-hydro-benchmark-v1',
  method: '2D shallow-water finite-volume, Audusse hydrostatic reconstruction + HLL flux, explicit forward-Euler finite-volume update, CFL-bounded substeps, closed walls, Manning friction optional',
  units: 'lengths m, velocities m/s, time s, g=9.81 m/s^2',
  syntheticOnly: true,
  lakeAtRest: slopedLakeAtRest(),
  standingSmallWave: {
    amplitudeMeters: 0.001,
    restingDepthMeters: 1.0,
    waveSpeedAndSymmetry: waveSpeedAndSymmetry(),
    convergence: standingWaveConvergence,
    observedOrders: convergenceOrders
  },
  ritterDryBedDamBreak: {
    initialDepthMeters: 0.5,
    timeSeconds: 0.15,
    cases: ritterCases
  },
  sillOverflow: {
    nx: sill.nx, ny: sill.ny,
    wetCellsBefore: sillInitial.wetCells,
    wetCellsAfter: sillFinal.wetCells,
    rightBasinWetCellsAfter: sillRightWet,
    volumeBefore: sillInitial.volume,
    volumeAfter: sillFinal.volume,
    residual: sillFinal.residual,
    minDepth: sillFinal.minDepth,
    peakSpeed: sillFinal.peakSpeed
  },
  shallowBeach: {
    wetCellsBefore: beachInitial.wetCells,
    wetCellsAfter: beachFinal.wetCells,
    volumeResidual: beachFinal.residual,
    minDepth: beachFinal.minDepth,
    peakSpeed: beachFinal.peakSpeed
  }
};
console.log(JSON.stringify(report, null, 2));
