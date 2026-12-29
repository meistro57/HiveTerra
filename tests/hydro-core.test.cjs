'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('../HiveTerra/hydro-core.js');

const G = 9.81;

function maxAbsMomentum(sim) {
  let max = 0;
  for (let i = 0; i < sim.n; i++) max = Math.max(max, Math.abs(sim.hu[i]), Math.abs(sim.hv[i]));
  return max;
}

function maxFinite(arr) {
  let max = 0;
  for (let i = 0; i < arr.length; i++) max = Math.max(max, Math.abs(arr[i]));
  return max;
}

function standingWaveSimulation(nx, ny = 4) {
  const width = 1, height = 1, dx = width / nx, dy = height / ny, n = nx * ny;
  const H0 = 1, A = 0.001, k = 2 * Math.PI / width;
  const b = new Float64Array(n), h = new Float64Array(n), hu = new Float64Array(n), hv = new Float64Array(n);
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const x = (i + 0.5) * dx;
      h[j * nx + i] = H0 + A * Math.cos(k * x);
    }
  }
  return {
    sim: H.createSimulation({ nx, ny, dx, dy, b, h, hu, hv, maxSubsteps: 256 }),
    width, H0, A, k, dx, dy,
    omega: k * Math.sqrt(G * H0),
    period: 2 * Math.PI / (k * Math.sqrt(G * H0))
  };
}

function ritterSimulation(nx, ny = 2) {
  const width = 2, height = 1, dx = width / nx, dy = height / ny, n = nx * ny;
  const H0 = 0.5, tEnd = 0.15, xdam = width / 2;
  const b = new Float64Array(n), h = new Float64Array(n), hu = new Float64Array(n), hv = new Float64Array(n);
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const x = (i + 0.5) * dx;
      h[j * nx + i] = x < xdam ? H0 : 0;
    }
  }
  const sim = H.createSimulation({ nx, ny, dx, dy, b, h, hu, hv, maxSubsteps: 256 });
  H.advanceTo(sim, tEnd, 100000);
  const c0 = Math.sqrt(G * H0);
  function exact(x) {
    const s = (x - xdam) / tEnd;
    if (x < xdam - c0 * tEnd) return H0;
    if (x > xdam + 2 * c0 * tEnd) return 0;
    const v = 2 * c0 - s;
    return v > 0 ? v * v / (9 * G) : 0;
  }
  return { sim, nx, ny, dx, dy, width, height, H0, tEnd, xdam, c0, exact };
}

test('deterministic synthetic tanks are bounded, finite and labelled synthetic', () => {
  for (const name of H.TANK_NAMES) {
    const a = H.createTank(name, { nx: 24, ny: 12 });
    const b = H.createTank(name, { nx: 24, ny: 12 });
    assert.deepEqual(a.b, b.b);
    assert.deepEqual(a.h, b.h);
    assert.equal(a.hu.length, 24 * 12);
    assert.ok(a.h.every(Number.isFinite));
    assert.ok(a.b.every(Number.isFinite));
    assert.ok(a.h.every(v => v >= 0));
    assert.ok(H.TANK_META[name].name.length > 3);
    assert.ok(H.TANK_META[name].description.length > 10);
    assert.ok(a.h.some(v => v > 0));
  }
  assert.throws(() => H.createTank('unknown'), /Unknown tank/);
  assert.throws(() => H.createTank('flat-still', { nx: 1, ny: 3 }), /dimensions/i);
  assert.throws(() => H.createTank('flat-still', { nx: 300, ny: 300 }), /dimensions/i);
  assert.throws(() => H.createTank('flat-still', { nx: 4, ny: 4, width: 0 }), /width/);
  assert.throws(() => H.createTank('flat-still', { nx: 4, ny: 4, height: NaN }), /height/);
});

test('well-balanced lake at rest stays at rest on flat and sloped bumpy beds', () => {
  const flat = H.createTankSimulation('flat-still', { nx: 24, ny: 12 });
  const before = flat.diagnostics();
  H.advanceTo(flat, 2.0, 100000);
  const after = flat.diagnostics();
  assert.ok(after.residual < 1e-12);
  assert.ok(maxAbsMomentum(flat) < 1e-12);
  assert.ok(Math.abs(after.volume - before.volume) < 1e-12);
  assert.equal(after.minDepth, 1);
  assert.equal(after.roundoffClipped, 0);

  const nx = 40, ny = 20, dx = 1 / nx, dy = 1 / ny, n = nx * ny;
  const b = new Float64Array(n), h = new Float64Array(n), hu = new Float64Array(n), hv = new Float64Array(n);
  const eta = 1.1;
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const x = (i + 0.5) * dx, y = (j + 0.5) * dy;
      const idx = j * nx + i;
      b[idx] = 0.35 + 0.25 * Math.sin(2 * Math.PI * x) + 0.12 * Math.cos(2 * Math.PI * y) + 0.2 * x;
      h[idx] = Math.max(0, eta - b[idx]);
    }
  }
  const sloped = H.createSimulation({ nx, ny, dx, dy, b, h, hu, hv, maxSubsteps: 256 });
  H.advanceTo(sloped, 2.0, 100000);
  const diag = sloped.diagnostics();
  assert.ok(Math.abs(diag.residual) < 1e-10);
  assert.ok(maxAbsMomentum(sloped) < 1e-10);
  let maxSurfaceError = 0;
  for (let i = 0; i < n; i++) if (sloped.h[i] > 1e-9) maxSurfaceError = Math.max(maxSurfaceError, Math.abs(sloped.b[i] + sloped.h[i] - eta));
  assert.ok(maxSurfaceError < 1e-12, `surface drift ${maxSurfaceError}`);
  assert.ok(diag.minDepth >= 0);
});

test('small smooth ripple evolves deterministically with mass, positivity and diagnostics', () => {
  const first = H.createTankSimulation('smooth-ripple', { nx: 40, ny: 20 });
  const initial = first.diagnostics();
  assert.equal(initial.peakSpeed, 0);
  const result = H.advanceTo(first, 0.4, 100000);
  const final = first.diagnostics();
  assert.ok(final.elapsed >= 0.4 - 1e-12);
  assert.ok(final.peakSpeed > 1e-3);
  assert.ok(Math.abs(first.volume() - initial.volume) < 1e-10);
  assert.ok(Math.abs(final.residual) < 1e-10);
  assert.ok(final.minDepth >= 0);
  assert.ok(final.wetCells > 0 && final.wetCells <= first.n);
  assert.ok(Math.abs(final.wetArea - final.wetCells * first.dx * first.dy) < 1e-12);
  assert.ok(final.kineticEnergy > 0 && final.potentialEnergy > 0 && final.totalEnergy > 0);
  assert.ok(Number.isFinite(final.maxWaveSpeed) && final.maxWaveSpeed > 0);
  assert.ok(final.lastCfl > 0 && final.lastCfl <= final.cflLimit + 1e-12);
  assert.ok(final.maxCflObserved <= first.cfl + 1e-12);
  assert.equal(final.unstable, false);
  assert.equal(result.calls > 0, true);
  assert.ok(Math.abs(first.ledger().residual) < 1e-10);

  const beforeH = Array.from(first.h), beforeHu = Array.from(first.hu), beforeHv = Array.from(first.hv);
  first.reset();
  assert.equal(first.stats.elapsed, 0);
  assert.ok(first.ledger().residual < 1e-12);
  H.advanceTo(first, 0.4, 100000);
  assert.deepEqual(Array.from(first.h), beforeH);
  assert.deepEqual(Array.from(first.hu), beforeHu);
  assert.deepEqual(Array.from(first.hv), beforeHv);
});

test('analytical small standing-wave benchmark checks wave speed, symmetry and grid convergence', () => {
  // Wave speed and symmetry from a standing mode in a closed basin.
  const nx = 64, ny = 4;
  const setup = standingWaveSimulation(nx, ny);
  const sim = setup.sim;
  // Analytical symmetry: eta(x,t) symmetric about center for a cos(2*pi*x/W) mode, and uniform in y.
  H.advanceTo(sim, setup.period * 0.25, 100000);
  let maxMirror = 0;
  let maxYVariation = 0;
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const h = sim.h[j * nx + i];
      const mirror = sim.h[j * nx + (nx - 1 - i)];
      maxMirror = Math.max(maxMirror, Math.abs(h - mirror));
      maxYVariation = Math.max(maxYVariation, Math.abs(h - sim.h[i]));
      assert.ok(Math.abs(sim.hv[j * nx + i]) < 1e-10);
    }
  }
  assert.ok(maxMirror < 1e-10, `standing symmetry error ${maxMirror}`);
  assert.ok(maxYVariation < 1e-10, `y uniformity error ${maxYVariation}`);
  assert.ok(Math.abs(sim.diagnostics().residual) < 1e-10);

  // Measure the oscillation period at a wall-adjacent probe via zero crossings.
  const probeSim = standingWaveSimulation(64, 4);
  const psim = probeSim.sim;
  const pIdx = 0; // cos(2*pi*x/W) near +1 at the first cell centre
  const crossings = [];
  let prev = psim.h[pIdx] - probeSim.H0;
  let prevT = 0;
  for (let k = 1; k <= 150; k++) {
    const target = probeSim.period * 1.5 * (k / 150);
    H.advanceTo(psim, target, 100000);
    const val = psim.h[pIdx] - probeSim.H0;
    if (prev !== 0 && val !== 0 && Math.sign(prev) !== Math.sign(val)) {
      const span = psim.stats.elapsed - prevT;
      const frac = Math.abs(prev) / (Math.abs(prev) + Math.abs(val));
      crossings.push(prevT + span * frac);
    }
    prev = val;
    prevT = psim.stats.elapsed;
  }
  assert.ok(crossings.length >= 3, `expected zero crossings, got ${crossings.length}`);
  const measuredPeriod = crossings[2] - crossings[0];
  const relPeriodError = Math.abs(measuredPeriod - probeSim.period) / probeSim.period;
  assert.ok(relPeriodError < 0.02, `period error ${relPeriodError}`);
  const waveSpeed = probeSim.width / measuredPeriod;
  const relWaveSpeedError = Math.abs(waveSpeed - Math.sqrt(G * probeSim.H0)) / Math.sqrt(G * probeSim.H0);
  assert.ok(relWaveSpeedError < 0.02, `wave speed error ${relWaveSpeedError}`);

  // Grid refinement: L2 error against the linear analytical solution at half a period.
  const errors = [];
  for (const res of [32, 64, 128]) {
    const s = standingWaveSimulation(res, 4);
    const T = s.period * 0.5;
    H.advanceTo(s.sim, T, 100000);
    const cosw = Math.cos(s.omega * T);
    let l2 = 0;
    for (let j = 0; j < 4; j++) {
      for (let i = 0; i < res; i++) {
        const x = (i + 0.5) * s.dx;
        const analytic = s.H0 + s.A * Math.cos(s.k * x) * cosw;
        const err = s.sim.h[j * res + i] - analytic;
        l2 += err * err;
      }
    }
    l2 = Math.sqrt(l2 / (res * 4));
    errors.push(l2);
    assert.ok(Math.abs(s.sim.diagnostics().residual) < 1e-10);
  }
  assert.ok(errors[1] < errors[0] && errors[2] < errors[1], `not converging: ${errors}`);
  const order1 = Math.log2(errors[0] / errors[1]);
  const order2 = Math.log2(errors[1] / errors[2]);
  assert.ok(order1 > 0.5 && order2 > 0.5, `convergence orders ${order1}, ${order2}`);
  assert.ok(errors[2] < 5e-5);
});

test('Ritter dry-bed dam-break benchmark validates wet/dry front, positivity and convergence', () => {
  const errors = [];
  for (const nx of [60, 120, 240]) {
    const r = ritterSimulation(nx, 2);
    let l1 = 0;
    let front = 0;
    let minH = Infinity;
    for (let j = 0; j < r.ny; j++) {
      for (let i = 0; i < r.nx; i++) {
        const x = (i + 0.5) * r.dx;
        const h = r.sim.h[j * r.nx + i];
        minH = Math.min(minH, h);
        assert.ok(h >= 0);
        l1 += Math.abs(h - r.exact(x)) * r.dx * r.dy;
        if (h > 1e-6) front = Math.max(front, x);
      }
    }
    const analyticVolume = r.H0 * r.xdam * r.height;
    const normL1 = l1 / analyticVolume;
    const frontExact = r.xdam + 2 * r.c0 * r.tEnd;
    const diag = r.sim.diagnostics();
    assert.ok(Math.abs(diag.volume - analyticVolume) < 1e-10, `volume error ${diag.volume - analyticVolume}`);
    assert.ok(Math.abs(diag.residual) < 1e-10);
    assert.ok(minH >= 0);
    assert.ok(r.sim.h.some(v => v === 0), 'expected dry cells');
    assert.ok(r.sim.h.some(v => v > 0), 'expected wet cells');
    assert.ok(Math.abs(front - frontExact) <= 0.08, `front error ${front - frontExact}`);
    assert.ok(diag.peakSpeed > 0);
    errors.push(normL1);
  }
  assert.ok(errors[1] < errors[0] && errors[2] < errors[1], `Ritter not converging: ${errors}`);
  assert.ok(errors[1] / errors[0] < 0.85 && errors[2] / errors[1] < 0.85);
});

test('sill overflow pools into second basin while disconnected dry terrain stays dry', () => {
  const sim = H.createTankSimulation('sill-overflow', { nx: 80, ny: 12 });
  const initial = sim.diagnostics();
  const rightStart = Math.floor(sim.nx * 0.63);
  function rightWetCells() {
    let wet = 0;
    for (let j = 0; j < sim.ny; j++) for (let i = rightStart; i < sim.nx; i++) if (sim.h[j * sim.nx + i] > sim.wetTolerance) wet++;
    return wet;
  }
  assert.equal(rightWetCells(), 0);
  H.advanceTo(sim, 4.0, 100000);
  const diag = sim.diagnostics();
  assert.ok(rightWetCells() > 0, 'water did not overflow sill into the right basin');
  assert.ok(diag.wetCells > initial.wetCells);
  assert.ok(Math.abs(diag.residual) < 1e-10);
  assert.ok(Math.abs(diag.volume - initial.volume) < 1e-10);
  assert.ok(diag.minDepth >= 0);
  assert.ok(diag.maxDepth > 0);
  assert.equal(diag.unstable, false);

  // Custom disconnected basin behind a high wall must remain completely dry.
  const nx = 60, ny = 16, dx = 1.5 / nx, dy = 0.5 / ny, n = nx * ny;
  const b = new Float64Array(n), h = new Float64Array(n), hu = new Float64Array(n), hv = new Float64Array(n);
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const idx = j * nx + i;
      const x = (i + 0.5) * dx;
      b[idx] = (x >= 0.5 && x <= 0.7) ? 1.0 : 0.0;
      h[idx] = x < 0.5 ? 0.3 : 0;
    }
  }
  const disconnected = H.createSimulation({ nx, ny, dx, dy, b, h, hu, hv });
  H.advanceTo(disconnected, 5.0, 100000);
  let pocketMax = 0;
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const x = (i + 0.5) * dx;
    if (x > 0.7) pocketMax = Math.max(pocketMax, disconnected.h[j * nx + i]);
  }
  assert.equal(pocketMax, 0, 'water appeared on disconnected dry terrain');
  assert.ok(Math.abs(disconnected.diagnostics().residual) < 1e-10);
  assert.ok(disconnected.diagnostics().minDepth >= 0);
});

test('shallow beach wetting/drying changes wet area and Manning friction reduces energy', () => {
  const beach = H.createTankSimulation('shallow-beach', { nx: 80, ny: 20 });
  const initial = beach.diagnostics();
  H.advanceTo(beach, 1.2, 100000);
  const evolved = beach.diagnostics();
  assert.ok(Math.abs(evolved.residual) < 1e-9);
  assert.ok(evolved.minDepth >= 0);
  assert.notEqual(evolved.wetCells, initial.wetCells, 'wet/dry front did not change');
  assert.ok(evolved.peakSpeed > 0);

  const frictionless = H.createTankSimulation('smooth-ripple', { nx: 32, ny: 16, manning: 0 });
  const frictional = H.createTankSimulation('smooth-ripple', { nx: 32, ny: 16, manning: 0.05 });
  H.advanceTo(frictionless, 0.8, 100000);
  H.advanceTo(frictional, 0.8, 100000);
  const e0 = frictionless.diagnostics();
  const e1 = frictional.diagnostics();
  assert.ok(Math.abs(e0.residual) < 1e-9 && Math.abs(e1.residual) < 1e-9);
  assert.ok(e1.totalEnergy < e0.totalEnergy, `friction energy ${e1.totalEnergy} >= ${e0.totalEnergy}`);
  assert.ok(e0.kineticEnergy >= 0 && e1.kineticEnergy >= 0);
});

test('bounded substeps, reset determinism and instability stop conditions are explicit', () => {
  const sim = H.createTankSimulation('smooth-ripple', { nx: 32, ny: 16, maxSubsteps: 2, cfl: 0.4 });
  const res = sim.step(100);
  assert.equal(res.clamped, true);
  assert.ok(res.integrated < 100);
  assert.equal(res.substeps, 2);
  assert.equal(sim.diagnostics().stopReason, 'maxSubsteps limit reached');
  assert.ok(Math.abs(sim.ledger().residual) < 1e-12);
  assert.throws(() => sim.step(-1), /nonnegative/);
  assert.throws(() => sim.step(NaN), /finite/);
  assert.equal(sim.step(0).integrated, 0);

  // Force a CFL timestep below a configured minimum; must flag instability, not silently clamp.
  const H0 = 1, dx = 0.01, ny = 2, nx = 2, n = nx * ny;
  const b = new Float64Array(n), h = new Float64Array(n), hu = new Float64Array(n), hv = new Float64Array(n);
  h.fill(H0);
  const unstable = H.createSimulation({ nx, ny, dx, dy: dx, b, h, hu, hv, dtMin: 1.0, cfl: 0.4 });
  assert.throws(() => unstable.step(0.1), /below minimum/i);
  const diag = unstable.diagnostics();
  assert.equal(diag.unstable, true);
  assert.match(diag.stopReason, /below minimum/i);
  assert.throws(() => unstable.step(0.1), /below minimum/i);
});

test('invalid inputs are rejected with finite bounded checks', () => {
  const base = () => H.createTank('flat-still', { nx: 4, ny: 3 });
  assert.throws(() => H.createSimulation(null), /object/);
  let t = base(); t.nx = 1; assert.throws(() => H.createSimulation(t), /dimensions/);
  t = base(); t.nx = 300; t.ny = 300; assert.throws(() => H.createSimulation(t), /dimensions/);
  t = base(); t.dx = 0; assert.throws(() => H.createSimulation(t), /dx/);
  t = base(); t.dx = NaN; assert.throws(() => H.createSimulation(t), /dx/);
  t = base(); t.dy = -1; assert.throws(() => H.createSimulation(t), /dy/);
  t = base(); t.g = 0; assert.throws(() => H.createSimulation(t), /g/);
  t = base(); t.g = 200; assert.throws(() => H.createSimulation(t), /g/);
  t = base(); t.cfl = 0; assert.throws(() => H.createSimulation(t), /cfl/);
  t = base(); t.cfl = 1.0; assert.throws(() => H.createSimulation(t), /cfl/);
  t = base(); t.dryTolerance = -1; assert.throws(() => H.createSimulation(t), /dryTolerance/);
  t = base(); t.maxSubsteps = 0; assert.throws(() => H.createSimulation(t), /maxSubsteps/);
  t = base(); t.maxSubsteps = 513; assert.throws(() => H.createSimulation(t), /maxSubsteps/);
  t = base(); t.dtMin = 0; assert.throws(() => H.createSimulation(t), /dtMin/);
  t = base(); t.dtMax = 2000; assert.throws(() => H.createSimulation(t), /dtMax/);
  t = base(); t.manning = -0.1; assert.throws(() => H.createSimulation(t), /manning/);
  t = base(); t.manning = 0.6; assert.throws(() => H.createSimulation(t), /manning/);
  t = base(); t.h = [1, 2]; assert.throws(() => H.createSimulation(t), /entries/);
  t = base(); t.h[0] = -0.1; assert.throws(() => H.createSimulation(t), /nonnegative/);
  t = base(); t.h[0] = NaN; assert.throws(() => H.createSimulation(t), /finite/);
  t = base(); t.b[0] = Infinity; assert.throws(() => H.createSimulation(t), /finite/);
  t = base(); t.h[0] = 0; t.hu[0] = 0; t.hv[0] = 0; assert.doesNotThrow(() => H.createSimulation(t));
  t.h[0] = 0; t.hu[0] = 1; assert.throws(() => H.createSimulation(t), /zero momentum/);
  assert.throws(() => H.advanceTo(null, 1), /Simulation required/);
  const s = H.createTankSimulation('flat-still', { nx: 4, ny: 3 });
  assert.throws(() => H.advanceTo(s, -1), /before/);
});
