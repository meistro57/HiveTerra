import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import {
  center,
  relief,
  cutaway,
  makeWaterArrays,
  updateWater,
  makeWaterCurtainArrays,
  updateWaterCurtain,
  depthAt,
  budget,
  QUALITY_TIERS,
  getQualityProfile,
  ledgerSnapshot,
  DATUM
} from '../src/model.mjs';
import { LIGHTING_PRESETS, computeAtmosphereState } from '../src/atmosphere.mjs';
import { createCameraPresets, CameraDirector, constrainCamera } from '../src/camera.mjs';
import { renderFallback2D } from '../src/fallback2d.mjs';

const require = createRequire(import.meta.url);
const Solver = require('../../../HiveTerra/solver.js');
const Terrain = require('../../../HiveTerra/terrain.js');
const raw = JSON.parse(readFileSync(new URL('../../../HiveTerra/data/lake-michigan-illinois-beach.json', import.meta.url), 'utf8'));
const grid = Terrain.parse(raw, 'Illinois Beach', Solver);

function simulation(level = DATUM) {
  const s = Solver.createSimulation(grid.solverInput, {
    cellSize: grid.cellSize,
    mode: 'lake',
    targetLevel: level,
    minDepth: 1e-4,
    maxDepth: 400,
    maxDt: 10,
    maxSubsteps: 20,
    exchange: 0.05,
    buildup: 0.05
  });
  s.reset(level, 'lake');
  return s;
}

test('measured heights, coordinates and true normals are preserved and no-data triangles excluded', () => {
  const g = relief(grid);
  assert.equal(g.positions.length, grid.cols * grid.rows * 3);
  assert.equal(g.trueNormals.length, grid.cols * grid.rows * 3);
  assert.equal(g.noDataEdge.length, grid.cols * grid.rows);

  for (let i = 0; i < grid.cells.length; i++) {
    if (grid.cells[i]) {
      assert(Math.abs(g.positions[i * 3 + 1] - (grid.elevation[i] - DATUM)) < 1e-5);
      assert.deepEqual([g.positions[i * 3], g.positions[i * 3 + 2]], center(grid, i));
      const len = Math.hypot(g.trueNormals[i * 3], g.trueNormals[i * 3 + 1], g.trueNormals[i * 3 + 2]);
      assert(Math.abs(len - 1) < 1e-4);
    }
  }
  for (const i of g.indices) assert.notEqual(grid.cells[i], 0);
  // Vertices immediately adjacent to the 5 no-data shoreline cells are explicitly flagged.
  assert(g.noDataEdge[13 * grid.cols + 24] === 1);
  assert(g.noDataEdge[13 * grid.cols + 26] === 1);
});

test('cutaway builds outer perimeter walls, internal valid/no-data walls and 5 explicit no-data plates', () => {
  const r = relief(grid);
  const c = cutaway(grid, r);
  assert(c.perimeterEdgeCount > 0);
  assert(c.noDataEdgeCount > 0, 'internal valid/no-data void edges must have cutaway walls');
  assert.equal(c.noDataCellCount, 5);
  assert.equal(c.noDataPlates.positions.length, 5 * 6 * 3);
  assert.equal(c.perimeter.positions.length, c.perimeterEdgeCount * 6 * 3);
  assert.equal(c.noDataWalls.positions.length, c.noDataEdgeCount * 6 * 3);
  for (const v of c.perimeter.positions) assert(Number.isFinite(v));
  for (const v of c.noDataWalls.positions) assert(Number.isFinite(v));
});

test('water geometry and perimeter curtain include only valid wet cells without mutating solver', () => {
  const s = simulation();
  const initial = s.totalVolume();
  const copy = Array.from(s.water);
  const a = updateWater(grid, s, makeWaterArrays(grid.cells.length));
  const expected = Array.from(grid.cells.keys()).filter(i => depthAt(grid, s, i) > 1e-4);
  assert.equal(a.count, expected.length * 6);
  assert.deepEqual(Array.from(a.cells.slice(0, a.count / 6)), expected);
  for (let j = 0; j < expected.length; j++) {
    const i = expected[j];
    const h = grid.elevation[i] + depthAt(grid, s, i) - DATUM + 0.025;
    assert(Math.abs(a.position[j * 18 + 1] - h) < 1e-5);
  }
  const curtain = updateWaterCurtain(grid, s, makeWaterCurtainArrays(grid));
  assert(curtain.count > 0);
  assert.equal(curtain.count % 6, 0);
  assert.equal(s.totalVolume(), initial);
  assert.deepEqual(Array.from(s.water), copy);
});

test('connected-level scenario changes water geometry, reset restores data without mutating terrain', () => {
  const elev = Array.from(grid.elevation);
  const s = simulation();
  const a = makeWaterArrays(grid.cells.length);
  updateWater(grid, s, a);
  const baseline = a.count;
  s.reset(179, 'lake');
  updateWater(grid, s, a);
  assert(a.count > baseline);
  s.reset(DATUM, 'lake');
  updateWater(grid, s, a);
  assert.equal(a.count, baseline);
  assert.deepEqual(Array.from(grid.elevation), elev);
});

test('no-data and world boundary do not create fake shore foam edges', () => {
  const g = { cols: 2, rows: 2, cellSize: 20, elevation: [175, 178, 177, 175], cells: [1, 1, 0, 2] };
  const s = { water: [1, 0, 0, 0], speed: [0.1, 0, 0, 0], sea: { level: 176 } };
  const a = updateWater(g, s, makeWaterArrays(4));
  assert.equal(a.count, 12);
  assert.deepEqual(Array.from(a.edges.slice(0, 4)), [0, 1, 0, 0]);
  assert.deepEqual(Array.from(a.shoreDir.slice(0, 2)), [1, 0]);
});

test('quality tiers bound pixel costs and shader features monotonically', () => {
  const tiers = ['pocket', 'balanced', 'ultra', 'cinematic'];
  let prevCap = 0;
  let prevShader = -1;
  for (const q of tiers) {
    const p = getQualityProfile(q);
    assert.equal(p.id, q);
    assert(p.pixelCap > prevCap);
    assert(p.shaderLevel > prevShader);
    prevCap = p.pixelCap;
    prevShader = p.shaderLevel;
    const d = budget(5120, 2880, 3, q);
    assert(5120 * 2880 * d * d <= p.pixelCap + 1);
  }
  assert.equal(QUALITY_TIERS.pocket.planarReflection, false);
  assert.equal(QUALITY_TIERS.balanced.planarReflection, false);
  assert.equal(QUALITY_TIERS.ultra.planarReflection, true);
  assert.equal(QUALITY_TIERS.ultra.postProcessing, false);
  assert.equal(QUALITY_TIERS.cinematic.planarReflection, true);
  assert.equal(QUALITY_TIERS.cinematic.postProcessing, true);
});

test('water-ledger outputs are bit-for-bit identical across all four quality presets', () => {
  const tiers = ['pocket', 'balanced', 'ultra', 'cinematic'];
  const snapshots = [];

  for (const tier of tiers) {
    const profile = getQualityProfile(tier);
    const dpr = budget(1920, 1080, 2, profile.id);
    assert(dpr > 0);
    const s = simulation(DATUM);
    s.setTarget(178.4, 'lake');
    for (let stepIdx = 0; stepIdx < 12; stepIdx++) {
      s.step(20, 3.0);
    }
    const waterOut = updateWater(grid, s, makeWaterArrays(grid.cells.length));
    const snap = ledgerSnapshot(grid, s);
    assert.equal(waterOut.count, snap.wetCells * 6);
    assert(Math.abs(snap.residual) <= 1e-6 + 1e-12 * (snap.initialVolume + snap.sourceAdded + snap.sourceRemoved));
    snapshots.push(snap);
  }

  for (let i = 1; i < snapshots.length; i++) {
    assert.deepEqual(snapshots[i], snapshots[0], `ledger mismatch on tier ${tiers[i]}`);
  }
});

test('atmosphere and day/night lighting presets produce valid normalized physical state', () => {
  for (const preset of Object.values(LIGHTING_PRESETS)) {
    const st = computeAtmosphereState(preset.elevation, preset.azimuth, preset.haze);
    const sunLen = Math.hypot(...st.sunDir);
    const moonLen = Math.hypot(...st.moonDir);
    const keyLen = Math.hypot(...st.keyDir);
    assert(Math.abs(sunLen - 1) < 1e-5);
    assert(Math.abs(moonLen - 1) < 1e-5);
    assert(Math.abs(keyLen - 1) < 1e-5);
    assert(st.exposure > 0.5 && st.exposure < 2.0);
    assert(st.hazeDensity >= 0);
  }
  const night = computeAtmosphereState(LIGHTING_PRESETS.night.elevation, LIGHTING_PRESETS.night.azimuth);
  const midday = computeAtmosphereState(LIGHTING_PRESETS.midday.elevation, LIGHTING_PRESETS.midday.azimuth);
  assert.equal(night.phase, 'Moonlit night');
  assert.equal(midday.phase, 'Midday');
  assert(night.nightFactor > 0.8);
  assert(midday.dayFactor > 0.9);
});

test('camera director handles presets, smooth flyover, cancellation and reduced-motion snap', () => {
  const presets = createCameraPresets(grid);
  assert.deepEqual(Object.keys(presets), ['overview', 'coastal', 'bluff', 'offshore', 'topdown']);

  const dir = new CameraDirector(grid, false);
  const p0 = presets.overview;
  const started = dir.startFlyover(p0.position, p0.target, p0.fov);
  assert.equal(started, null);
  assert.equal(dir.isAnimating(), true);

  let pose = null;
  for (let i = 0; i < 200 && dir.isAnimating(); i++) {
    pose = dir.step(0.05);
  }
  assert(pose && pose.done);
  assert.equal(dir.isAnimating(), false);
  assert(Math.hypot(pose.pos[0] - presets.coastal.position[0], pose.pos[2] - presets.coastal.position[2]) < 1e-3);

  // Reduced motion snaps immediately without animated sweep.
  const reduced = new CameraDirector(grid, true);
  const snap = reduced.startFlyover(p0.position, p0.target, p0.fov);
  assert(snap && snap.done);
  assert.equal(reduced.isAnimating(), false);

  // Spatial constraint keeps camera above seabed.
  const pos = [0, -900, 0];
  const tgt = [9000, 9000, -9000];
  constrainCamera(pos, tgt, grid, 5);
  assert(pos[1] > -100);
  assert(Math.abs(tgt[0]) <= grid.cols * grid.cellSize * 0.55);
});

test('Canvas2D fallback renders measured grid, marks 5 no-data cells [85,85,85], and never mutates solver', () => {
  const s = simulation(DATUM);
  const volBefore = s.totalVolume();
  const fills = [];
  let polyCount = 0;
  const mockCtx = {
    fillStyle: '',
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
    fillRect() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    closePath() {},
    fill() {
      polyCount++;
      fills.push(this.fillStyle);
    }
  };
  renderFallback2D(mockCtx, 640, 400, grid, s, { viewWet: true, sunElevation: 0.2 });
  assert(polyCount >= grid.cols * grid.rows);
  const noDataDraws = fills.filter(c => c === 'rgb(85,85,85)').length;
  assert.equal(noDataDraws, 5, 'Canvas2D fallback must draw all 5 missing-coverage cells as rgb(85,85,85)');
  assert.equal(s.totalVolume(), volBefore);
});

test('shader sources are self-contained, free of external URLs and stitch cleanly', () => {
  const atmo = readFileSync(new URL('../src/atmosphere.glsl', import.meta.url), 'utf8');
  const shaders = ['sky.vert', 'sky.frag', 'terrain.vert', 'terrain.frag', 'cutaway.vert', 'cutaway.frag', 'water.vert', 'water.frag', 'curtain.vert', 'curtain.frag', 'post.vert', 'post.frag'];
  for (const name of shaders) {
    const src = readFileSync(new URL('../src/' + name, import.meta.url), 'utf8');
    assert(!/https?:\/\//i.test(src), `${name} must not reference external URLs`);
    if (name.endsWith('.frag') && name !== 'post.frag') {
      assert(src.includes('// __ATMOSPHERE_INCLUDE__'), `${name} must include shared atmosphere`);
      const stitched = src.replace('// __ATMOSPHERE_INCLUDE__', atmo);
      assert(stitched.includes('sampleSkyRadiance'));
      assert(stitched.includes('finalizeColor'));
    }
  }
});
