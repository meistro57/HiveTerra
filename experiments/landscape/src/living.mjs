// Mission 020: validated consumption of hiveterra-hydro-snapshot-v1 into the
// existing 3D shoreline, plus a deterministic fixed-quantum living-stepper.
// Rendering presets/cadence NEVER touch the numerical core or its ledger.

export const LIVING_MODE = 'living-water-v1';
export const SNAPSHOT_FORMAT = 'hiveterra-hydro-snapshot-v1';
export const LIVING_QUANTUM_SECONDS = 1;
export const DEFAULT_SNAPSHOT_CADENCE_MS = 100;
export const MAX_GRID_CELLS = 16384;
export const LIVING_SCENARIOS = Object.freeze({
  hold: Object.freeze({ target: 176.0, rate: 0 }),
  rise: Object.freeze({ target: 176.3, rate: 0.6 }),
  fall: Object.freeze({ target: 175.7, rate: 0.6 }),
  custom: null
});

function fail(msg) { throw new Error(msg); }
function isObj(v) { return v !== null && typeof v === 'object'; }
function arrayLength(v) { return Array.isArray(v) || ArrayBuffer.isView(v) ? v.length : -1; }
function isFiniteNumber(v) { return typeof v === 'number' && Number.isFinite(v); }
function isNonEmpty(v) { return typeof v === 'string' && v.trim().length > 0; }
function sameArrayApprox(a, b, tol) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (typeof a[i] !== 'number' || typeof b[i] !== 'number' || Math.abs(a[i] - b[i]) > tol) return false;
  }
  return true;
}

function validateMaskArray(arr, n, name) {
  if (arrayLength(arr) !== n) fail(`${name} length mismatch: expected ${n}, got ${arrayLength(arr)}`);
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const v = arr[i];
    if (v !== 0 && v !== 1) fail(`${name}[${i}] must be 0 or 1`);
    out[i] = v;
  }
  return out;
}

function validateFiniteArray(arr, n, name) {
  if (arrayLength(arr) !== n) fail(`${name} length mismatch: expected ${n}, got ${arrayLength(arr)}`);
  for (let i = 0; i < n; i++) {
    if (!isFiniteNumber(arr[i])) fail(`${name}[${i}] must be finite`);
  }
}

function validateNullableArray(arr, n, name) {
  if (arrayLength(arr) !== n) fail(`${name} length mismatch: expected ${n}, got ${arrayLength(arr)}`);
  for (let i = 0; i < n; i++) {
    const v = arr[i];
    if (v !== null && !isFiniteNumber(v)) fail(`${name}[${i}] must be finite or null`);
  }
}

function validateGridContract(snapshot, grid) {
  if (!isObj(grid)) fail('Parsed terrain grid required for snapshot validation');
  if (!isObj(snapshot) || !isObj(snapshot.grid)) fail('Snapshot grid metadata required');
  const sg = snapshot.grid;
  if (sg.cols !== grid.cols || sg.rows !== grid.rows) fail(`Snapshot dimensions mismatch: expected ${grid.cols}x${grid.rows}, got ${sg.cols}x${sg.rows}`);
  if (sg.dx !== grid.cellSize || sg.dy !== grid.cellSize) fail(`Snapshot grid spacing must equal measured ${grid.cellSize} m cell size`);
  if (sg.cols < 2 || sg.rows < 2 || sg.cols * sg.rows > MAX_GRID_CELLS) fail('Snapshot grid exceeds bounded cell limit');
  if (!Array.isArray(sg.originSurveyNW) || sg.originSurveyNW.length !== 2 || !sameArrayApprox(sg.originSurveyNW, grid.origin, 1e-6)) {
    fail('Snapshot origin does not match parsed terrain origin');
  }
  const derivedBounds = [grid.origin[0], grid.origin[1] - grid.rows * grid.cellSize, grid.origin[0] + grid.cols * grid.cellSize, grid.origin[1]];
  if (!Array.isArray(sg.bounds) || sg.bounds.length !== 4 || !sameArrayApprox(sg.bounds, derivedBounds, 1e-6)) {
    fail('Snapshot bounds do not match parsed terrain bounds');
  }
  if (sg.coreRowOrder !== 'south-to-north' || sg.surveyRowOrder !== 'north-to-south') fail('Snapshot row-order ordering is unsupported');
  if (sg.mapping !== 'core (i,j) -> survey (col=i, row=rows-1-j); +x east, +y north') fail('Snapshot spatial mapping does not match survey contract');
}

function validateSnapshotMetadata(snapshot, grid, n) {
  if (snapshot.format !== SNAPSHOT_FORMAT) fail(`Unsupported snapshot format: ${snapshot.format}`);
  validateGridContract(snapshot, grid);
  if (!isObj(snapshot.vertical)) fail('Snapshot vertical metadata required');
  if (snapshot.vertical.surveyVerticalDatum !== 'EPSG:5609') fail('Snapshot vertical datum must be EPSG:5609 (IGLD85)');
  if (snapshot.vertical.localReferenceIgld85 !== 176) fail('Snapshot local vertical reference must be 176 m IGLD85');
  if (snapshot.vertical.mapping !== 'z_local = z_IGLD85 - 176.0 m; z_IGLD85 = z_local + 176.0 m') fail('Snapshot vertical mapping is unsupported');
  if (!isObj(snapshot.provenance) || !isNonEmpty(snapshot.provenance.product) || !isNonEmpty(snapshot.provenance.attribution) || !isNonEmpty(snapshot.provenance.surveyDate) || !isNonEmpty(snapshot.provenance.accessDate)) {
    fail('Snapshot provenance is incomplete');
  }
  if (!isObj(snapshot.source)) fail('Snapshot source metadata required');
  if (!isNonEmpty(snapshot.source.tileId) || !isNonEmpty(snapshot.source.manifestId)) fail('Snapshot source tile/manifest identity required');
  if (snapshot.source.checksumsVerified !== true) fail('Snapshot source checksums must be verified before rendering');
  if (!/^[a-f0-9]{64}$/.test(snapshot.source.fileSha256 || '') || !/^[a-f0-9]{64}$/.test(snapshot.source.subsetSha256 || '')) fail('Snapshot source SHA-256 checksums are invalid');
  if (grid.provenance && grid.provenance.subsetSha256 && snapshot.source.subsetSha256 !== grid.provenance.subsetSha256) {
    fail('Snapshot subset checksum does not match the 3D survey terrain');
  }
  if (!isFiniteNumber(snapshot.elapsedSimSeconds) || snapshot.elapsedSimSeconds < 0) fail('Snapshot elapsed time must be finite and nonnegative');
  if (!Array.isArray(snapshot.limitations) || snapshot.limitations.length < 4) fail('Snapshot limitations disclosure missing');
  if (!isObj(snapshot.coverage)) fail('Snapshot coverage metadata required');
  const cov = snapshot.coverage;
  if (cov.totalCells !== n || cov.cellSizeMeters !== grid.cellSize || cov.widthMeters !== grid.cols * grid.cellSize || cov.heightMeters !== grid.rows * grid.cellSize) {
    fail('Snapshot coverage metadata does not match grid');
  }
  if (!Array.isArray(cov.bounds) || cov.bounds.length !== 4 || !sameArrayApprox(cov.bounds, snapshot.grid.bounds, 1e-6)) fail('Snapshot coverage bounds mismatch');
  if (!isObj(snapshot.boundary) || (snapshot.boundary.mode !== 'reservoir' && snapshot.boundary.mode !== 'closed')) fail('Snapshot boundary mode must be reservoir or closed');
  for (const key of ['boundaryIn', 'boundaryOut']) {
    if (!isFiniteNumber(snapshot.boundary[key]) || snapshot.boundary[key] < 0) fail(`Snapshot boundary.${key} must be finite and nonnegative`);
  }
  if (snapshot.boundary.mode === 'closed' && (Math.abs(snapshot.boundary.boundaryIn) > 1e-9 || Math.abs(snapshot.boundary.boundaryOut) > 1e-9)) {
    fail('Closed-domain snapshot must not report boundary exchange');
  }
  if (snapshot.boundary.reservoirLevelIgld85 !== null && snapshot.boundary.reservoirLevelIgld85 !== undefined && !isFiniteNumber(snapshot.boundary.reservoirLevelIgld85)) {
    fail('Snapshot prescribed reservoir level must be finite or null');
  }
  if (!isObj(snapshot.ledger)) fail('Snapshot volume ledger required');
  for (const key of ['initialVolume', 'currentVolume', 'sourceAdded', 'sourceRemoved', 'boundaryIn', 'boundaryOut', 'residual']) {
    if (!isFiniteNumber(snapshot.ledger[key])) fail(`Snapshot ledger.${key} must be finite`);
  }
  for (const key of ['initialVolume', 'currentVolume', 'sourceAdded', 'sourceRemoved', 'boundaryIn', 'boundaryOut']) {
    if (snapshot.ledger[key] < 0) fail(`Snapshot ledger.${key} must be nonnegative`);
  }
  if (!isObj(snapshot.diagnostics)) fail('Snapshot diagnostics required');
  const diag = snapshot.diagnostics;
  for (const key of ['elapsed', 'volume', 'initialVolume', 'sourceAdded', 'sourceRemoved', 'boundaryIn', 'boundaryOut', 'residual', 'minDepth', 'maxDepth', 'peakSpeed', 'wetCells', 'wetArea', 'lastDt', 'lastCfl', 'cflLimit', 'maxCflObserved']) {
    if (!isFiniteNumber(diag[key])) fail(`Snapshot diagnostics.${key} must be finite`);
  }
  if (diag.elapsed < 0 || Math.abs(diag.elapsed - snapshot.elapsedSimSeconds) > 1e-6) fail('Snapshot elapsed time disagrees with diagnostics');
  if (diag.unstable === true || diag.stopReason || diag.instability) fail('Snapshot reports a numerical stop/instability condition');
  if (diag.minDepth < 0 || diag.peakSpeed < 0 || diag.wetCells < 0) fail('Snapshot diagnostics contain invalid negative values');
  if (!Array.isArray(snapshot.flags)) fail('Snapshot flags array required');
  for (const flag of snapshot.flags) {
    if (!isObj(flag) || !isNonEmpty(flag.code) || !['info', 'warning', 'error'].includes(flag.severity) || !isNonEmpty(flag.message)) fail('Snapshot flag is malformed');
    if (flag.severity === 'error') fail(`Snapshot contains error flag ${flag.code}: ${flag.message}`);
  }
  const ledger = snapshot.ledger, boundary = snapshot.boundary;
  const tol = (a, b, scale = 1) => Math.abs(a - b) <= 1e-7 + 1e-9 * Math.max(scale, Math.abs(a), Math.abs(b));
  if (!tol(ledger.currentVolume, diag.volume) || !tol(ledger.initialVolume, diag.initialVolume)) fail('Snapshot ledger volume disagrees with diagnostics');
  if (!tol(ledger.boundaryIn, diag.boundaryIn) || !tol(ledger.boundaryOut, diag.boundaryOut) || !tol(boundary.boundaryIn, diag.boundaryIn) || !tol(boundary.boundaryOut, diag.boundaryOut)) {
    fail('Snapshot boundary exchange disagrees with diagnostics/ledger');
  }
  if (!tol(ledger.sourceAdded, diag.sourceAdded) || !tol(ledger.sourceRemoved, diag.sourceRemoved) || !tol(ledger.residual, diag.residual)) fail('Snapshot source ledger disagrees with diagnostics');
  const expectedResidual = diag.volume - (diag.initialVolume + diag.boundaryIn + diag.sourceAdded - diag.sourceRemoved - diag.boundaryOut);
  if (!tol(diag.residual, expectedResidual, Math.max(1, Math.abs(diag.volume)))) fail('Snapshot volume ledger residual is inconsistent');
}

/**
 * Strictly validate and adapt a hiveterra-hydro-snapshot-v1 to the parsed 3D
 * survey grid orientation (survey row-major, row 0 north) without mutating input.
 */
export function adaptHydroSnapshot(snapshot, grid) {
  if (!isObj(snapshot) || !isObj(snapshot.states)) fail('Snapshot states required');
  const cols = grid && grid.cols, rows = grid && grid.rows, n = cols * rows;
  if (!isObj(grid) || !Number.isInteger(cols) || !Number.isInteger(rows) || arrayLength(grid.cells) !== n || arrayLength(grid.elevation) !== n) fail('Parsed survey grid required');
  validateSnapshotMetadata(snapshot, grid, n);
  const st = snapshot.states;
  for (const key of ['bedIgld85', 'bedLocal', 'surfaceElevationIgld85', 'velocityEastU', 'velocityNorthV']) {
    validateNullableArray(st[key], n, `states.${key}`);
  }
  validateNullableArray(st.depthMeters, n, 'states.depthMeters');
  const validMask = validateMaskArray(st.validMask, n, 'states.validMask');
  const activeMask = validateMaskArray(st.activeMask, n, 'states.activeMask');
  const wetMask = validateMaskArray(st.wetMask, n, 'states.wetMask');
  const noDataMask = validateMaskArray(st.noDataMask, n, 'states.noDataMask');
  const reservoirMask = validateMaskArray(st.reservoirMask, n, 'states.reservoirMask');
  const out = {
    bedIgld85: new Array(n), bedLocal: new Array(n), depthMeters: new Array(n), surfaceElevationIgld85: new Array(n),
    velocityEastU: new Array(n), velocityNorthV: new Array(n)
  };
  const outMasks = {
    validMask: new Uint8Array(n), activeMask: new Uint8Array(n), wetMask: new Uint8Array(n),
    noDataMask: new Uint8Array(n), reservoirMask: new Uint8Array(n)
  };
  let activeCount = 0, reservoirCount = 0, noDataCount = 0, wetCount = 0, validCount = 0, volumeSum = 0;
  const area = grid.cellSize * grid.cellSize;
  for (let surveyRow = 0; surveyRow < rows; surveyRow++) {
    for (let col = 0; col < cols; col++) {
      const sIdx = surveyRow * cols + col;
      const coreRow = rows - 1 - surveyRow;
      const cIdx = coreRow * cols + col;
      const valid = validMask[cIdx], active = activeMask[cIdx], res = reservoirMask[cIdx], nd = noDataMask[cIdx], wet = wetMask[cIdx];
      if (valid !== (active || res ? 1 : 0)) fail(`states.validMask inconsistent at survey cell ${sIdx}`);
      if (active + res + nd !== 1) fail(`states masks must assign each cell to exactly one of active/reservoir/no-data (survey cell ${sIdx})`);
      if (nd) {
        for (const key of ['bedIgld85', 'bedLocal', 'depthMeters', 'surfaceElevationIgld85', 'velocityEastU', 'velocityNorthV']) {
          if (st[key][cIdx] !== null) fail(`No-data cell must preserve null ${key} (survey cell ${sIdx})`);
        }
        if (wet !== 0) fail(`No-data cell cannot be wet (survey cell ${sIdx})`);
      } else {
        const bed = st.bedIgld85[cIdx];
        const local = st.bedLocal[cIdx];
        const depth = st.depthMeters[cIdx];
        const surf = st.surfaceElevationIgld85[cIdx];
        const u = st.velocityEastU[cIdx];
        const v = st.velocityNorthV[cIdx];
        if (!isFiniteNumber(bed) || bed < 165 || bed > 190) fail(`Invalid bed elevation at survey cell ${sIdx}`);
        if (!isFiniteNumber(local) || Math.abs(local - (bed - 176)) > 1e-6) fail(`Local/IGLD85 vertical mapping mismatch at survey cell ${sIdx}`);
        if (!isFiniteNumber(depth) || depth < 0) fail(`Invalid depth at survey cell ${sIdx}`);
        if (!isFiniteNumber(surf) || Math.abs(surf - (bed + depth)) > 1e-5) fail(`Surface elevation must equal bed + depth at survey cell ${sIdx}`);
        if (!isFiniteNumber(u) || !isFiniteNumber(v)) fail(`Velocity must be finite at survey cell ${sIdx}`);
        if (res) {
          if (Math.abs(u) > 1e-12 || Math.abs(v) > 1e-12) fail(`Prescribed reservoir cell must have zero velocity (survey cell ${sIdx})`);
          if (wet !== 0) fail(`Prescribed reservoir cell must not be marked active-wet (survey cell ${sIdx})`);
        }
        if (active) {
          if (wet === 1 && depth <= 0) fail(`Wet active cell must have positive depth (survey cell ${sIdx})`);
          if (wet === 0 && (Math.abs(u) > 1e-12 || Math.abs(v) > 1e-12)) fail(`Dry active cell must have zero computed velocity (survey cell ${sIdx})`);
        }
      }
      out.bedIgld85[sIdx] = st.bedIgld85[cIdx];
      out.bedLocal[sIdx] = st.bedLocal[cIdx];
      out.depthMeters[sIdx] = st.depthMeters[cIdx];
      out.surfaceElevationIgld85[sIdx] = st.surfaceElevationIgld85[cIdx];
      out.velocityEastU[sIdx] = st.velocityEastU[cIdx];
      out.velocityNorthV[sIdx] = st.velocityNorthV[cIdx];
      outMasks.validMask[sIdx] = valid;
      outMasks.activeMask[sIdx] = active;
      outMasks.wetMask[sIdx] = wet;
      outMasks.noDataMask[sIdx] = nd;
      outMasks.reservoirMask[sIdx] = res;
      if (nd) noDataCount++;
      if (active) { activeCount++; volumeSum += st.depthMeters[cIdx] * area; if (wet) wetCount++; }
      if (res) reservoirCount++;
      if (valid) validCount++;
    }
  }
  // Verify exact survey mask correspondence and bed agreement with the 3D grid.
  for (let i = 0; i < n; i++) {
    const gt = grid.cells[i];
    if (gt === 0 && !outMasks.noDataMask[i]) fail(`Survey no-data mismatch at cell ${i}`);
    if (gt === 1 && !outMasks.activeMask[i]) fail(`Survey active-terrain mismatch at cell ${i}`);
    if (gt === 2 && !outMasks.reservoirMask[i]) fail(`Survey reservoir mismatch at cell ${i}`);
    if (gt !== 0) {
      if (Math.abs(out.bedIgld85[i] - grid.elevation[i]) > 1e-4) fail(`Snapshot bed elevation disagrees with measured 3D terrain at cell ${i}`);
    }
  }
  const cov = snapshot.coverage;
  if (cov.activeCells !== activeCount || cov.reservoirCells !== reservoirCount || cov.noDataCells !== noDataCount ||
      (cov.validCells !== undefined && cov.validCells !== validCount)) {
    fail('Snapshot coverage counts disagree with masks');
  }
  const diag = snapshot.diagnostics;
  if (diag.wetCells !== wetCount) fail(`Snapshot diagnostics wetCells ${diag.wetCells} disagrees with wetMask count ${wetCount}`);
  if (Math.abs(diag.wetArea - wetCount * area) > Math.max(1e-6, area * 1e-9)) fail('Snapshot wetArea disagrees with wetMask count');
  if (Math.abs(snapshot.ledger.currentVolume - volumeSum) > 1e-5 + 1e-8 * Math.max(1, volumeSum)) fail('Snapshot current volume disagrees with depth integral');
  if (reservoirCount > 0 && snapshot.boundary.mode === 'reservoir') {
    if (!isFiniteNumber(snapshot.boundary.reservoirLevelIgld85)) fail('Open-reservoir snapshot requires finite prescribed reservoir level');
  }
  let surfaceSum = 0, surfaceCells = 0;
  for (let i = 0; i < n; i++) {
    if (outMasks.activeMask[i] && outMasks.wetMask[i]) {
      surfaceSum += out.surfaceElevationIgld85[i] - 176;
      surfaceCells++;
    }
  }
  const nominalSurfaceRel = surfaceCells > 0
    ? surfaceSum / surfaceCells
    : (isFiniteNumber(snapshot.boundary.reservoirLevelIgld85) ? snapshot.boundary.reservoirLevelIgld85 - 176 : 0);

  const copyJson = v => JSON.parse(JSON.stringify(v));
  return {
    format: snapshot.format,
    elapsedSimSeconds: snapshot.elapsedSimSeconds,
    grid: copyJson(snapshot.grid),
    vertical: copyJson(snapshot.vertical),
    provenance: copyJson(snapshot.provenance),
    source: copyJson(snapshot.source),
    coverage: copyJson(snapshot.coverage),
    boundary: copyJson(snapshot.boundary),
    ledger: copyJson(snapshot.ledger),
    diagnostics: copyJson(snapshot.diagnostics),
    flags: copyJson(snapshot.flags),
    limitations: copyJson(snapshot.limitations),
    counts: { activeCells: activeCount, reservoirCells: reservoirCount, noDataCells: noDataCount, wetCells: wetCount, validCells: validCount },
    nominalSurfaceRel,
    states: { ...out, ...outMasks }
  };
}

/** Reject stale/out-of-order snapshot deliveries and validate accepted updates. */
export function createSnapshotGate() {
  let generation = 0;
  let lastElapsed = -Infinity;
  let current = null;
  let lastReject = null;
  return {
    begin() { generation++; lastElapsed = -Infinity; current = null; lastReject = null; return generation; },
    get generation() { return generation; },
    get current() { return current; },
    get lastReject() { return lastReject; },
    accept(token, snapshot, grid) {
      if (token !== generation) { lastReject = { reason: 'stale-generation', token, generation }; return { accepted: false, reason: 'stale-generation' }; }
      let adapted;
      try { adapted = adaptHydroSnapshot(snapshot, grid); }
      catch (err) { lastReject = { reason: 'invalid', message: err.message }; return { accepted: false, reason: 'invalid', error: err.message }; }
      if (adapted.elapsedSimSeconds < lastElapsed - 1e-9) {
        lastReject = { reason: 'stale-elapsed', elapsed: adapted.elapsedSimSeconds, lastElapsed };
        return { accepted: false, reason: 'stale-elapsed' };
      }
      lastElapsed = adapted.elapsedSimSeconds;
      current = adapted;
      lastReject = null;
      return { accepted: true, snapshot: adapted };
    }
  };
}

/**
 * Deterministic fixed-quantum driver over the measured-terrain hydro core.
 * Playback/quality/render cadence choose how many whole 1 s quanta are requested,
 * never the substep policy for a quantum. At equal integrated model time the
 * physical state and ledger are identical across rendering presets.
 */
export function createLivingStepper({ Hydro, HydroTerrain, adapted, options = {} }) {
  if (!Hydro || typeof Hydro.createSimulation !== 'function') fail('Hydro core module required');
  if (!HydroTerrain || typeof HydroTerrain.createMeasuredSimulation !== 'function') fail('Hydro terrain adapter required');
  if (!isObj(adapted)) fail('Adapted measured survey required');
  const reference = options.referenceLevelIgld85 === undefined ? 176 : options.referenceLevelIgld85;
  const target = options.targetLevelIgld85 === undefined ? reference : options.targetLevelIgld85;
  const rate = options.riseRateMHour === undefined ? 0 : options.riseRateMHour;
  const boundaryMode = options.boundaryMode || 'reservoir';
  const created = HydroTerrain.createMeasuredSimulation(adapted, Hydro, {
    referenceLevelIgld85: reference,
    targetLevelIgld85: target,
    riseRateMHour: rate,
    boundaryMode,
    cfl: 0.45,
    dryTolerance: 1e-6,
    wetTolerance: 1e-6,
    maxSubsteps: 128,
    dtMax: 10,
    dtMin: 1e-10,
    manning: 0
  });
  const sim = created.sim;
  const meta = created.metadata;
  let accumulator = 0;
  let quantaExecuted = 0;

  function integrateQuantum() {
    let remaining = LIVING_QUANTUM_SECONDS;
    let guard = 0;
    while (remaining > 1e-9) {
      if (guard++ > 1000) fail('Living stepper could not integrate a bounded 1 s quantum');
      const result = sim.step(remaining);
      if (!result || !(result.integrated > 0)) fail('Living stepper made no numerical progress');
      remaining -= result.integrated;
      if (!Number.isFinite(remaining) || remaining < -1e-6) fail('Living stepper integrated beyond fixed quantum');
    }
    quantaExecuted++;
    return LIVING_QUANTUM_SECONDS;
  }
  function advanceWholeQuanta(wholeQuanta) {
    for (let i = 0; i < wholeQuanta; i++) integrateQuantum();
    return {
      quanta: wholeQuanta,
      integratedSeconds: wholeQuanta * LIVING_QUANTUM_SECONDS,
      remainderSeconds: accumulator,
      elapsed: sim.stats.elapsed
    };
  }
  return {
    sim,
    adapted,
    metadata: meta,
    options: { referenceLevelIgld85: reference, targetLevelIgld85: target, riseRateMHour: rate, boundaryMode },
    get elapsed() { return sim.stats.elapsed; },
    get quantaExecuted() { return quantaExecuted; },
    get remainderSeconds() { return accumulator; },
    /** Accumulate requested simulation seconds and execute whole fixed 1 s quanta. */
    advance(deltaSimSeconds) {
      if (!isFiniteNumber(deltaSimSeconds) || deltaSimSeconds < 0) fail('advance delta must be finite and nonnegative');
      accumulator += deltaSimSeconds;
      const whole = Math.floor(accumulator + 1e-9);
      accumulator = Math.max(0, accumulator - whole);
      return advanceWholeQuanta(whole);
    },
    /** Explicit user step: exact integer simulated seconds, independent of accumulator. */
    stepExact(seconds) {
      if (!Number.isInteger(seconds) || seconds < 0) fail('stepExact requires nonnegative integer simulated seconds');
      return advanceWholeQuanta(seconds);
    },
    reset() { sim.reset(); accumulator = 0; quantaExecuted = 0; return this.elapsed; },
    captureSnapshot() {
      return HydroTerrain.buildSnapshot(adapted, sim, {
        boundaryMode,
        referenceLevelIgld85: reference,
        targetLevelIgld85: target
      });
    }
  };
}
