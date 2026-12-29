/**
 * Mission 013 — Graphics verification, benchmark statistics, silent-fallback
 * detection, visual regression contracts, build-lock verification, and
 * water-ledger quality-invariance verification.
 *
 * Pure zero-dependency Node ESM library used by scripts/verify_graphics.mjs
 * and tests/graphics-verification.test.cjs.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';

const require = createRequire(import.meta.url);

export const CAPS = Object.freeze({
  MAX_FRAMES: 600,
  MIN_FRAMES: 1,
  MAX_DURATION_MS: 30000,
  MAX_CANVAS_SIDE: 4096
});

export const EXECUTION_MODES = Object.freeze([
  'native-gpu',
  'software',
  'unsupported-gpu',
  'fallback'
]);

const SOFTWARE_RENDERER_PATTERNS = [
  /swiftshader/i,
  /llvmpipe/i,
  /softpipe/i,
  /microsoft basic render driver/i,
  /\bwarp\b/i,
  /software rasterizer/i,
  /mesa offscreen/i,
  /subzero/i,
  /\bcpu\b.*adapter/i
];

export function isSoftwareRendererString(rendererString) {
  if (typeof rendererString !== 'string' || !rendererString.trim()) return false;
  return SOFTWARE_RENDERER_PATTERNS.some((re) => re.test(rendererString));
}

/**
 * Classifies a view's execution mode into one of four explicit categories:
 *   - 'native-gpu'      : WebGL/WebGL2/WebGPU on hardware GPU
 *   - 'software'        : WebGL/WebGL2/WebGPU running on software rasterizer
 *   - 'unsupported-gpu' : GPU unavailable/rejected with no active renderer
 *   - 'fallback'        : Explicit or recovered CPU / Canvas2D renderer
 */
export function classifyExecutionMode({ backend, rendererString = '', isFallback = false, gpuSupported = true } = {}) {
  const normBackend = String(backend || '').trim().toLowerCase();

  if (
    normBackend === 'unavailable' ||
    normBackend === 'unsupported' ||
    normBackend === 'none' ||
    normBackend === 'error' ||
    (!gpuSupported && !isFallback && (!normBackend || normBackend === 'starting'))
  ) {
    return 'unsupported-gpu';
  }

  if (
    isFallback ||
    normBackend === 'cpu' ||
    normBackend === 'canvas2d' ||
    normBackend === 'classic' ||
    normBackend.includes('fallback')
  ) {
    return 'fallback';
  }

  if (normBackend === 'webgpu' || normBackend === 'webgl2' || normBackend === 'webgl' || normBackend === 'three-webgl') {
    if (isSoftwareRendererString(rendererString)) return 'software';
    if (!rendererString || !String(rendererString).trim()) {
      // Unknown GPU string cannot be claimed as native hardware without evidence.
      return 'software';
    }
    return 'native-gpu';
  }

  return 'unsupported-gpu';
}

/**
 * Ensures a view never silently falls back while claiming GPU success, and
 * never labels a software rasterizer as native hardware GPU.
 */
export function assertNoSilentFallback(viewReport) {
  const errors = [];
  if (!viewReport || typeof viewReport !== 'object') {
    return { ok: false, errors: ['Missing view report object'] };
  }
  const {
    view = 'unknown',
    claimedGpuSuccess = false,
    backend = '',
    statusText = '',
    rendererString = '',
    executionMode = '',
    contextLostTriggered = false,
    postLossBackend = '',
    postLossStatusText = ''
  } = viewReport;

  const normBackend = String(backend).toLowerCase();
  const normStatus = String(statusText).toLowerCase();

  if (!EXECUTION_MODES.includes(executionMode)) {
    errors.push(`${view}: invalid executionMode "${executionMode}"`);
  }

  if (executionMode === 'native-gpu' && isSoftwareRendererString(rendererString)) {
    errors.push(`${view}: software renderer ("${rendererString}") masquerading as native-gpu`);
  }

  if (claimedGpuSuccess && (executionMode === 'fallback' || executionMode === 'unsupported-gpu')) {
    errors.push(`${view}: claimed GPU success while executionMode is "${executionMode}" (backend="${backend}")`);
  }

  if (executionMode === 'fallback' && /\bwebgpu\b|\bwebgl2?\b/.test(normBackend)) {
    errors.push(`${view}: fallback mode still reporting GPU backend "${backend}"`);
  }

  if (executionMode === 'unsupported-gpu' && /\bwebgpu\b|\bwebgl2?\b/.test(normBackend)) {
    errors.push(`${view}: unsupported-gpu mode still reporting active GPU backend "${backend}"`);
  }

  if (contextLostTriggered) {
    const postNorm = String(postLossBackend).toLowerCase();
    const postStatusNorm = String(postLossStatusText).toLowerCase();
    if (/\bwebgl2?\b|\bwebgpu\b/.test(postNorm) && !postNorm.includes('fallback') && !postNorm.includes('cpu')) {
      errors.push(`${view}: after context loss, backend still reports "${postLossBackend}" instead of fallback/unavailable`);
    }
    if (postStatusNorm && !/(fallback|canvas2d|cpu|lost|unavailable)/.test(postStatusNorm)) {
      errors.push(`${view}: after context loss, UI status "${postLossStatusText}" does not disclose fallback or loss`);
    }
  }

  if (executionMode === 'fallback' && normStatus && /(^|[^a-z])(webgl2?|webgpu)([^a-z]|$)/.test(normStatus) && !/(fallback|cpu|canvas2d|lost|unavailable)/.test(normStatus)) {
    errors.push(`${view}: UI status "${statusText}" reports GPU without disclosing fallback`);
  }

  return { ok: errors.length === 0, errors };
}

export function assertFinitePositiveInt(value, name, max = Number.MAX_SAFE_INTEGER) {
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value) || value < 1 || value > max) {
    throw new Error(`${name} must be a finite integer in [1, ${max}], got ${String(value)}`);
  }
  return value;
}

export function assertCanvasDimensions(width, height, label = 'canvas') {
  assertFinitePositiveInt(width, `${label}.width`, CAPS.MAX_CANVAS_SIDE);
  assertFinitePositiveInt(height, `${label}.height`, CAPS.MAX_CANVAS_SIDE);
  return { width, height };
}

function percentile(sorted, p) {
  if (sorted.length === 1) return sorted[0];
  const idx = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

/**
 * Computes bounded browser FPS and frame-time percentiles.
 * Rejects non-finite, negative, empty, or over-cap inputs.
 */
export function summarizeFrameTimings(samplesMs, options = {}) {
  const maxFrames = options.maxFrames !== undefined
    ? assertFinitePositiveInt(options.maxFrames, 'maxFrames', CAPS.MAX_FRAMES)
    : CAPS.MAX_FRAMES;

  if (!Array.isArray(samplesMs) || samplesMs.length < CAPS.MIN_FRAMES) {
    throw new Error('Frame timing samples must be a non-empty array');
  }
  if (samplesMs.length > maxFrames) {
    throw new Error(`Frame timing sample count ${samplesMs.length} exceeds cap ${maxFrames}`);
  }

  let totalMs = 0;
  const clean = new Array(samplesMs.length);
  for (let i = 0; i < samplesMs.length; i++) {
    const v = samplesMs[i];
    if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) {
      throw new Error(`Non-finite or non-positive frame time at index ${i}: ${String(v)}`);
    }
    if (v > CAPS.MAX_DURATION_MS) {
      throw new Error(`Single frame time ${v} ms exceeds cap ${CAPS.MAX_DURATION_MS} ms`);
    }
    clean[i] = v;
    totalMs += v;
  }

  const sorted = clean.slice().sort((a, b) => a - b);
  const meanMs = totalMs / sorted.length;
  const p50Ms = percentile(sorted, 50);
  const p95Ms = percentile(sorted, 95);
  const p99Ms = percentile(sorted, 99);
  const round2 = (n) => Math.round(n * 100) / 100;

  return {
    count: sorted.length,
    totalMs: round2(totalMs),
    minMs: round2(sorted[0]),
    meanMs: round2(meanMs),
    p50Ms: round2(p50Ms),
    p95Ms: round2(p95Ms),
    p99Ms: round2(p99Ms),
    maxMs: round2(sorted[sorted.length - 1]),
    browserFps: round2(1000 / meanMs),
    p50Fps: round2(1000 / p50Ms)
  };
}

/**
 * Evaluates hardware-independent pixel/variance invariants rather than brittle
 * bit-exact GPU screenshots.
 */
export function evaluatePixelStats(stats, contract = {}) {
  const {
    label = 'capture',
    minNonZeroRatio = 0.5,
    minMeanL = 8,
    maxMeanL = 245,
    minStdL = 4,
    minDistinctBuckets = 0
  } = contract;

  const errors = [];
  if (!stats || typeof stats !== 'object') {
    return { ok: false, errors: [`${label}: missing pixel stats`] };
  }

  for (const field of ['meanR', 'meanG', 'meanB', 'meanL', 'stdL', 'nonZeroRatio']) {
    const val = stats[field];
    if (typeof val !== 'number' || !Number.isFinite(val)) {
      errors.push(`${label}: non-finite ${field} (${String(val)})`);
    }
  }
  if (errors.length) return { ok: false, errors };

  if (stats.nonZeroRatio < minNonZeroRatio) {
    errors.push(`${label}: render appears blank/sparse (nonZeroRatio=${stats.nonZeroRatio} < ${minNonZeroRatio})`);
  }
  if (stats.meanL < minMeanL || stats.meanL > maxMeanL) {
    errors.push(`${label}: luminance mean ${stats.meanL} outside [${minMeanL}, ${maxMeanL}]`);
  }
  if (stats.stdL < minStdL) {
    errors.push(`${label}: frame is too flat/single-color (stdL=${stats.stdL} < ${minStdL})`);
  }
  if (minDistinctBuckets > 0) {
    if (typeof stats.distinctBuckets !== 'number' || !Number.isFinite(stats.distinctBuckets) || stats.distinctBuckets < minDistinctBuckets) {
      errors.push(`${label}: color diversity too low (distinctBuckets=${stats.distinctBuckets} < ${minDistinctBuckets})`);
    }
  }

  return { ok: errors.length === 0, errors };
}

function sha256File(filePath) {
  const buf = fs.readFileSync(filePath);
  return {
    sha256: crypto.createHash('sha256').update(buf).digest('hex'),
    bytes: buf.byteLength
  };
}

function isPinnedVersion(spec) {
  if (typeof spec !== 'string' || !spec.trim()) return false;
  const s = spec.trim();
  if (s === '*' || s === 'latest' || s === 'next' || s.startsWith('^') || s.startsWith('~') || s.startsWith('>') || s.startsWith('<')) {
    return false;
  }
  return /^\d+\.\d+\.\d+([-.+][0-9A-Za-z.-]+)?$/.test(s);
}

const EXTERNAL_ASSET_RE = /<(?:script|link|img|iframe)\b[^>]*(?:src|href)\s*=\s*["']https?:\/\//i;

/**
 * Reproducible build-lock & offline static-bundle verification.
 * Checks:
 *  - experiments/landscape & experiments/ocean-lab package.json + package-lock.json
 *  - exact pinned dependency versions + matching lockfile integrity hashes
 *  - committed bundles exist, non-empty, SHA-256 recorded
 *  - optional rebuild-check when node_modules is installed
 *  - root HTML/CSS/JS pages contain zero external CDN asset loads
 *  - bundled immutable data manifests exist with valid SHA-256 digests
 */
export function verifyBuildLocks(repoRoot, options = {}) {
  const { rebuildCheck = false } = options;
  const errors = [];
  const experiments = [];

  const specs = [
    {
      name: 'landscape',
      dir: path.join(repoRoot, 'experiments/landscape'),
      bundle: path.join(repoRoot, 'HiveTerra/landscape/landscape.bundle.js')
    },
    {
      name: 'ocean-lab',
      dir: path.join(repoRoot, 'experiments/ocean-lab'),
      bundle: path.join(repoRoot, 'HiveTerra/ocean-lab/ocean.bundle.js')
    }
  ];

  for (const spec of specs) {
    const pkgPath = path.join(spec.dir, 'package.json');
    const lockPath = path.join(spec.dir, 'package-lock.json');
    const record = {
      name: spec.name,
      lockfileValid: false,
      pinnedDependencies: true,
      bundleExists: false,
      bundleBytes: 0,
      bundleSha256: null,
      lockfileSha256: null,
      rebuildStatus: 'not-requested'
    };

    if (!fs.existsSync(pkgPath)) {
      errors.push(`${spec.name}: missing package.json`);
      experiments.push(record);
      continue;
    }
    if (!fs.existsSync(lockPath)) {
      errors.push(`${spec.name}: missing package-lock.json`);
      experiments.push(record);
      continue;
    }

    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    record.lockfileSha256 = sha256File(lockPath).sha256;

    if (!Number.isInteger(lock.lockfileVersion) || lock.lockfileVersion < 2) {
      errors.push(`${spec.name}: package-lock.json lockfileVersion must be >= 2`);
    }
    if (!lock.packages || typeof lock.packages !== 'object') {
      errors.push(`${spec.name}: package-lock.json missing packages map`);
    } else {
      const allDeps = Object.assign({}, pkg.dependencies || {}, pkg.devDependencies || {});
      let allPinned = true;
      for (const [dep, version] of Object.entries(allDeps)) {
        if (!isPinnedVersion(version)) {
          allPinned = false;
          errors.push(`${spec.name}: dependency "${dep}" is not strictly pinned ("${version}")`);
        }
        const entry = lock.packages[`node_modules/${dep}`];
        if (!entry) {
          errors.push(`${spec.name}: dependency "${dep}" missing from package-lock.json`);
        } else {
          if (entry.version !== version) {
            errors.push(`${spec.name}: lockfile version mismatch for "${dep}" (pkg=${version}, lock=${entry.version})`);
          }
          if (typeof entry.integrity !== 'string' || !/^sha(256|384|512)-/.test(entry.integrity)) {
            errors.push(`${spec.name}: lockfile entry for "${dep}" missing integrity hash`);
          }
        }
      }
      record.pinnedDependencies = allPinned;
      record.lockfileValid = errors.filter((e) => e.startsWith(`${spec.name}:`)).length === 0;
    }

    if (!fs.existsSync(spec.bundle)) {
      errors.push(`${spec.name}: missing committed bundle ${path.relative(repoRoot, spec.bundle)}`);
    } else {
      const digest = sha256File(spec.bundle);
      record.bundleExists = digest.bytes > 0;
      record.bundleBytes = digest.bytes;
      record.bundleSha256 = digest.sha256;
      if (digest.bytes === 0) errors.push(`${spec.name}: committed bundle is empty`);
    }

    if (rebuildCheck) {
      const hasModules = fs.existsSync(path.join(spec.dir, 'node_modules'));
      if (!hasModules) {
        record.rebuildStatus = 'skipped (node_modules not installed; run npm ci offline/local to rebuild-diff)';
      } else if (record.bundleExists) {
        const beforeSha = record.bundleSha256;
        const backupBuf = fs.readFileSync(spec.bundle);
        try {
          execFileSync('npm', ['run', 'build'], { cwd: spec.dir, stdio: 'pipe', timeout: 60000 });
          const afterSha = sha256File(spec.bundle).sha256;
          if (afterSha === beforeSha) {
            record.rebuildStatus = 'verified-identical';
          } else {
            record.rebuildStatus = `drift-detected (committed=${beforeSha.slice(0, 12)}, rebuilt=${afterSha.slice(0, 12)})`;
            errors.push(`${spec.name}: rebuilt bundle hash differs from committed bundle`);
          }
        } finally {
          // Restore exact committed bytes so verification check never leaves dirty worktree.
          fs.writeFileSync(spec.bundle, backupBuf);
        }
      }
    }

    experiments.push(record);
  }

  // Offline zero-CDN check across all HTML entrypoints.
  const htmlFiles = [
    'HiveTerra/index.html',
    'HiveTerra/globe.html',
    'HiveTerra/regions.html',
    'HiveTerra/landscape/index.html',
    'HiveTerra/ocean-lab/index.html'
  ];
  const checkedHtml = [];
  for (const rel of htmlFiles) {
    const abs = path.join(repoRoot, rel);
    if (!fs.existsSync(abs)) {
      errors.push(`missing HTML entrypoint ${rel}`);
      continue;
    }
    const content = fs.readFileSync(abs, 'utf8');
    if (EXTERNAL_ASSET_RE.test(content)) {
      errors.push(`${rel}: contains external http(s) script/stylesheet/asset reference`);
    }
    checkedHtml.push({ path: rel, sha256: sha256File(abs).sha256 });
  }

  // Key immutable data manifests present.
  const dataFiles = [
    'HiveTerra/data/lake-michigan-illinois-beach.json',
    'HiveTerra/data/globe/manifest.json',
    'HiveTerra/data/coastal-tiles/manifest.json',
    'HiveTerra/data/lake-michigan-region.json'
  ];
  const dataDigests = [];
  for (const rel of dataFiles) {
    const abs = path.join(repoRoot, rel);
    if (!fs.existsSync(abs)) {
      errors.push(`missing immutable data file ${rel}`);
      continue;
    }
    dataDigests.push({ path: rel, ...sha256File(abs) });
  }

  return {
    ok: errors.length === 0,
    errors,
    experiments,
    checkedHtml,
    dataDigests
  };
}

/**
 * Proves quality settings and rendering backends never alter the water ledger
 * at equal integrated model time (Mission 013 acceptance criterion).
 */
export function verifyWaterLedgerInvariance(repoRoot) {
  const Solver = require(path.join(repoRoot, 'HiveTerra/solver.js'));
  const Terrain = require(path.join(repoRoot, 'HiveTerra/terrain.js'));
  const WaterRender = require(path.join(repoRoot, 'HiveTerra/water-render.js'));

  const rawLake = JSON.parse(
    fs.readFileSync(path.join(repoRoot, 'HiveTerra/data/lake-michigan-illinois-beach.json'), 'utf8')
  );
  const grid = Terrain.parse(rawLake, 'lake-michigan-illinois-beach.json', Solver);

  const scenarios = [
    { name: 'storm-surge (+0.5 m)', targetDelta: 0.5, riseRate: 0.5, steps: 25, dt: 60 },
    { name: 'ice-melt (+0.8 m)', targetDelta: 0.8, riseRate: 0.5, steps: 25, dt: 60 }
  ];
  const qualities = ['high', 'balanced', 'performance', 'auto'];
  const results = [];
  const errors = [];

  for (const scenario of scenarios) {
    let baselineLedger = null;
    const perQuality = {};

    for (const quality of qualities) {
      const sim = Solver.createSimulation(grid.solverInput, {
        cellSize: grid.cellSize,
        mode: 'lake',
        targetLevel: grid.baseline
      });
      sim.setTarget(grid.baseline + scenario.targetDelta, 'lake');

      const profile = WaterRender.resolveQuality(quality, {
        devicePixelRatio: 2,
        mobile: quality === 'performance',
        hardwareConcurrency: quality === 'performance' ? 4 : 8,
        reduceMotion: false
      });

      const w = Math.min(profile.cpuMaxSide || 120, 120);
      const h = Math.max(1, Math.round(w * (grid.rows / grid.cols)));
      for (let i = 0; i < scenario.steps; i++) {
        sim.step(scenario.dt, scenario.riseRate);
        WaterRender.renderPixels(grid, sim, {
          width: w,
          height: h,
          time: i * 0.25,
          view: 'depth',
          seaLevel: sim.sea.level,
          speedScale: 0.05,
          quality: profile.name
        });
      }

      const ledger = {
        elapsed: sim.stats.elapsed,
        level: sim.sea.level,
        targetLevel: sim.sea.targetLevel,
        totalVolume: sim.totalVolume(),
        initialVolume: sim.stats.initialVolume,
        sourceAdded: sim.stats.sourceAdded,
        sourceRemoved: sim.stats.sourceRemoved,
        boundaryOut: sim.stats.boundaryOut,
        residual: sim.massBalance()
      };
      perQuality[quality] = ledger;

      if (!baselineLedger) {
        baselineLedger = ledger;
      } else {
        for (const key of Object.keys(baselineLedger)) {
          if (ledger[key] !== baselineLedger[key]) {
            errors.push(
              `${scenario.name}: quality "${quality}" diverged on ${key} (${ledger[key]} !== ${baselineLedger[key]})`
            );
          }
        }
      }
      const tolerance = 1e-6 + 1e-12 * (ledger.initialVolume + ledger.sourceAdded + ledger.sourceRemoved);
      if (!Number.isFinite(ledger.residual) || Math.abs(ledger.residual) > tolerance) {
        errors.push(`${scenario.name} (${quality}): water-ledger residual ${ledger.residual} exceeds tolerance ${tolerance}`);
      }
    }

    results.push({
      scenario: scenario.name,
      integratedSeconds: baselineLedger.elapsed,
      qualitiesChecked: qualities,
      identical: errors.filter((e) => e.startsWith(scenario.name)).length === 0,
      ledger: baselineLedger
    });
  }

  return { ok: errors.length === 0, errors, results };
}
